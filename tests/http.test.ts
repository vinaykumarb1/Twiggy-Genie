import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApp } from '../src/app.js';
import type { Model } from '../src/agent/model.js';
import { freshStore, seed } from './fixtures.js';

let base: string;
let token: string;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let store: Awaited<ReturnType<typeof freshStore>>;
before(async () => {
  store = await freshStore();
  token = (await seed(store)).token;
  server = createApp(store).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close?.(); });

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('HTTP', () => {
  test('rejects missing token, foreign origin and bad input', async () => {
    assert.equal((await post('/mcp', {})).status, 401);
    assert.equal((await post('/mcp', {}, { authorization: `Bearer ${token}`, origin: 'https://evil.example' })).status, 403);
    assert.equal((await post('/api/cart', { mode: 'add', userId: 'x' }, { authorization: `Bearer ${token}` })).status, 400);
  });
  test('login works and wrong password fails', async () => {
    assert.equal((await post('/api/auth/login', { email: 'a@example.com', password: 'correct-horse-battery' })).status, 200);
    assert.equal((await post('/api/auth/login', { email: 'a@example.com', password: 'wrong-password-123' })).status, 401);
  });
  test('evaluation token creates a fresh profiled user and returns a usable token', async () => {
    const response = await post('/api/eval/token', {
      diet: 'veg', allergens: ['peanuts'], city: 'Testville', budget: 500,
    });
    assert.equal(response.status, 201);
    const body = await response.json() as { token: string };
    assert.ok(body.token);
    const profile = await fetch(`${base}/api/profile`, { headers: { authorization: `Bearer ${body.token}` } });
    assert.equal(profile.status, 200);
    assert.deepEqual(await profile.json(), {
      diet: 'veg', allergens: ['peanuts'], city: 'Testville', address: '',
      defaultBudgetPaise: 50_000, location: null,
    });
  });
  test('evaluation token rejects unsupported diet values and extra fields', async () => {
    const input = { diet: 'nonveg', allergens: [], city: 'Testville', budget: 500 };
    assert.equal((await post('/api/eval/token', { ...input, diet: 'vegan' })).status, 400);
    assert.equal((await post('/api/eval/token', { ...input, surprise: true })).status, 400);
  });
  test('recommendations are authenticated and reject invalid time zones', async () => {
    assert.equal((await fetch(`${base}/api/recommendations`)).status, 401);
    const response = await fetch(`${base}/api/recommendations?timezone=Not%2FAZone`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { code: string }).code, 'INVALID_INPUT');
  });
  test('chat reports missing Gemini configuration before opening a stream', async () => {
    const response = await post('/api/chat', { message: 'Hello' }, { authorization: `Bearer ${token}` });
    assert.equal(response.status, 503);
    assert.equal(((await response.json()) as { code: string }).code, 'AI_UNAVAILABLE');
  });
  test('chat reports provider failures without exposing provider error details', async () => {
    const failingModel: Model = {
      async turn() { throw Object.assign(new Error('private-provider-detail'), { status: 503 }); },
    };
    const failingServer = createApp(store, { model: failingModel }).listen(0);
    await new Promise((resolve) => failingServer.once('listening', resolve));
    const url = `http://127.0.0.1:${(failingServer.address() as AddressInfo).port}/api/chat`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: 'Hello' }),
      });
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.match(body, /Gemini is temporarily busy/);
      assert.doesNotMatch(body, /private-provider-detail/);
    } finally {
      await new Promise<void>((resolve, reject) => failingServer.close((error) => error ? reject(error) : resolve()));
    }
  });
});

for (const mode of ['legacy', 'auto'] as const) {
  test(`MCP (${mode} client): all eight tools`, async () => {
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['add_to_cart', 'cancel_order', 'get_menu', 'place_order',
      'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r: any = await client.callTool({ name, arguments: args });
      assert.ok(!r.isError, `${name}: ${JSON.stringify(r.content)}`);
      return r.structuredContent;
    };
    assert.ok((await call('search_restaurants', { query: 'plain' })).results.length);
    await call('get_menu', { restaurantId: 'r1' });
    await call('add_to_cart', { mode: 'add', dishId: 'plain' });
    assert.equal((await call('view_cart')).totalPaise, 10_000);
    const { confirmationId } = await call('preview_order');
    const placed = await call('place_order', { confirmationId });
    assert.equal(placed.orders.length, 1);
    await call('track_order', { orderId: placed.orders[0].id });
    assert.equal((await call('cancel_order', { orderId: placed.orders[0].id })).status, 'CANCELLED');
    const replay: any = await client.callTool({ name: 'place_order', arguments: { confirmationId } });
    assert.equal(replay.isError, true);
    const extra: any = await client.callTool({ name: 'view_cart', arguments: { userId: 'someone' } }).catch(() => ({ isError: true }));
    assert.equal(extra.isError, true);
    await client.close();
  });
}
