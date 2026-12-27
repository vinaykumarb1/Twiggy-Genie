import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newConversation, runTurn, type AgentEvent } from '../src/agent/agent.js';
import { toGenerateContentContents, type Model, type Step } from '../src/agent/model.js';
import { commerce } from '../src/domain/commerce.js';
import { mcpHandlerFor } from '../src/mcp.js';
import { freshStore, seed } from './fixtures.js';

/** A scripted stand-in for Gemini. It tests our loop, not the model's judgement. */
const scripted = (...turns: [string, object][][]): Model & { seen: Step[][]; tools: string[] } => {
  let n = 0;
  const m = {
    seen: [] as Step[][], tools: [] as string[],
    async turn({ input, tools, onText }: Parameters<Model['turn']>[0]) {
      m.seen.push(input); m.tools = tools.map((t) => t.name);
      const calls = turns[n++] ?? [];
      if (!calls.length) onText('ok');
      return { usage: { inputTokens: 1, outputTokens: 1 },
        steps: calls.map(([name, args], i) => ({ type: 'function_call', id: `c${n}-${i}`, name, arguments: args })) };
    },
  };
  return m;
};

async function run(model: Model, message = 'hi') {
  const store = await freshStore();
  const { userId } = await seed(store);
  const shop = commerce(store);
  const conversation = newConversation(userId, 'hi');
  const events: AgentEvent[] = [];
  await runTurn({ model, handler: mcpHandlerFor(shop, userId), conversation, message, emit: (e) => events.push(e) });
  const close = async () => { await store.close?.(); };
  return { store, shop, userId, events, conversation, close };
}

test('agent cannot place orders and never sees the confirmation id', async () => {
  const model = scripted(
    [['add_to_cart', { mode: 'add', dishId: 'plain' }]],
    [['preview_order', {}]],
    [['place_order', { confirmationId: 'x'.repeat(40) }]],
  );
  const r = await run(model);
  assert.ok(!model.tools.includes('place_order') && !model.tools.includes('cancel_order'));
  const preview: any = r.events.find((e) => e.type === 'preview');
  assert.ok(preview.preview.confirmationId);
  assert.ok(!JSON.stringify(model.seen).includes(preview.preview.confirmationId));
  assert.equal((await r.shop.orders(r.userId)).length, 0);
  await r.close();
});

test('allergies, diet and budgets stated in chat are enforced even when the model drops them', async () => {
  const r = await run(scripted(
    [['search_restaurants', {}]],
    [['add_to_cart', { mode: 'add', dishId: 'peanut' }]],
  ), 'No peanuts, vegetarian, under ₹300.');
  assert.equal((await r.shop.viewCart(r.userId)).lines.length, 0);
  assert.ok(r.events.some((e) => e.type === 'tool' && e.name === 'add_to_cart' && !e.ok));
  await r.close();
});

test('Hinglish dietary, allergen and rupee limits are carried into search even when the model drops them', async () => {
  const r = await run(scripted(
    [['search_restaurants', {}]],
  ), 'Bhai kuch shakahari, moongfali nahi, ₹200 ke andar.');
  const results = r.events.find((e) => e.type === 'results');
  assert.ok(results && results.type === 'results');
  const dishes = (results.results as Array<{ dishes: Array<{ id: string }> }>).flatMap((x) => x.dishes);
  assert.ok(dishes.some((dish) => dish.id === 'plain'), `Expected the affordable veg fixture; got ${JSON.stringify(dishes)}`);
  assert.ok(dishes.every((dish) => !['peanut', 'unknown', 'chicken', 'feast'].includes(dish.id)), `Unsafe search results: ${JSON.stringify(dishes)}`);
  await r.close();
});

test('a rupee budget is converted before searching even if the model sends rupees as paise', async () => {
  const r = await run(scripted(
    [['search_restaurants', { maxPricePaise: 300 }]],
  ), 'Find vegetarian dishes under ₹300.');
  const results = r.events.find((e) => e.type === 'results');
  assert.ok(results && results.type === 'results');
  const dishes = (results.results as Array<{ dishes: Array<{ id: string; pricePaise: number }> }>).flatMap((x) => x.dishes);
  assert.ok(dishes.some((dish) => dish.id === 'plain'));
  assert.ok(dishes.every((dish) => dish.pricePaise <= 30_000));
  await r.close();
});

test('Jain preference stated in chat requires a Jain-friendly dish', async () => {
  const r = await run(scripted(
    [['add_to_cart', { mode: 'add', dishId: 'chicken' }]],
  ), 'I only want Jain food.');
  assert.equal((await r.shop.viewCart(r.userId)).lines.length, 0);
  assert.ok(r.events.some((e) => e.type === 'tool' && e.name === 'add_to_cart' && !e.ok));
  await r.close();
});

test('Gemini content preserves tool calls, results, signatures, and following user turns', () => {
  const contents = toGenerateContentContents([
    { type: 'user_input', content: [{ type: 'text', text: 'Find food' }] },
    { type: 'model_output', content: [{ type: 'text', text: 'Searching.' }] },
    { type: 'function_call', id: 'call-1', name: 'search_restaurants', arguments: { city: 'Bengaluru' }, signature: 'signature' },
    { type: 'function_result', call_id: 'call-1', name: 'search_restaurants', result: [{ type: 'text', text: '{"results":[]}' }] },
    { type: 'user_input', content: [{ type: 'text', text: 'Show dosa' }] },
  ]);

  assert.deepEqual(contents, [
    { role: 'user', parts: [{ text: 'Find food' }] },
    { role: 'model', parts: [
      { text: 'Searching.' },
      { functionCall: { id: 'call-1', name: 'search_restaurants', args: { city: 'Bengaluru' } }, thoughtSignature: 'signature' },
    ] },
    { role: 'user', parts: [
      { functionResponse: { id: 'call-1', name: 'search_restaurants', response: { results: [] } } },
    ] },
    { role: 'user', parts: [{ text: 'Show dosa' }] },
  ]);
});
