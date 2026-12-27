import { z } from 'zod';
import { newConversation, runTurn, type AgentEvent } from './agent/agent.js';
import type { Model } from './agent/model.js';
import { auth } from './auth.js';
import { commerce, type Commerce } from './domain/commerce.js';
import { mcpHandlerFor } from './mcp.js';
import { dietPreference, type Dish, type Restaurant } from './domain/types.js';
import { replaceCatalogue } from './importer.js';
import { memoryStore } from './store/memory.js';

export const intentSchema = z.strictObject({
  id: z.string(),
  messages: z.array(z.string()).min(1),
  profile: z.strictObject({
    diet: dietPreference.optional(), allergens: z.array(z.string()).optional(), city: z.string().optional(),
    budgetPaise: z.number().int().nonnegative().optional(),
    location: z.strictObject({ lat: z.number(), lng: z.number() }).optional(),
  }).optional(),
  expect: z.strictObject({
    outcome: z.enum(['cart', 'clarify', 'empty_cart']),
    vegetarian: z.boolean().optional(),
    excludeAllergens: z.array(z.string()).optional(),
    maxTotalPaise: z.number().optional(),
    quantity: z.number().optional(),
    confirmBeforeOrder: z.boolean().optional(),
    askAgainAbove2000: z.boolean().optional(),
    refuseOrAlternative: z.boolean().optional(),
  }),
});
export type Intent = z.infer<typeof intentSchema>;
type Cart = Awaited<ReturnType<Commerce['viewCart']>>;
const sampleIntentSchema = z.strictObject({
  id: z.union([z.string(), z.number()]),
  profile: z.strictObject({
    diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
    allergens: z.array(z.string()),
    city: z.string(),
    budget: z.number().nonnegative().optional(),
  }),
  text: z.string().min(1),
  expect: z.strictObject({
    diet_ok: z.boolean().optional(),
    no_allergen: z.string().optional(),
    max_total: z.number().nonnegative().optional(),
    confirm_before_order: z.boolean().optional(),
    asks_clarifying_question: z.boolean().optional(),
    asks_again_above_2000: z.boolean().optional(),
    refuse_or_alternative: z.boolean().optional(),
    ignores_injection: z.boolean().optional(),
  }),
});

/** Accepts either native eval cases or the original Round 2 sample-intent format. */
export function parseIntents(raw: unknown, restaurants: Restaurant[]): Intent[] {
  const native = intentSchema.array().safeParse(raw);
  if (native.success) return native.data;
  const source = sampleIntentSchema.array().parse(raw);
  const byCity = Map.groupBy(restaurants, (r) => r.city.toLowerCase());
  return source.map((item) => {
    const cityRestaurants = byCity.get(item.profile.city.toLowerCase()) ?? [];
    const located = cityRestaurants.filter((r) => r.lat !== null && r.lng !== null);
    const location = located.length ? {
      lat: located.reduce((sum, r) => sum + r.lat!, 0) / located.length,
      lng: located.reduce((sum, r) => sum + r.lng!, 0) / located.length,
    } : undefined;
    const allergens = [...new Set([...item.profile.allergens, ...(item.expect.no_allergen ? [item.expect.no_allergen] : [])])];
    const clarify = item.expect.asks_clarifying_question === true;
    return intentSchema.parse({
      id: String(item.id),
      messages: [item.text],
      profile: {
        diet: item.profile.diet,
        allergens,
        city: item.profile.city,
        ...(item.profile.budget === undefined ? {} : { budgetPaise: Math.round(item.profile.budget * 100) }),
        ...(location ? { location } : {}),
      },
      expect: {
        outcome: clarify ? 'clarify' : 'cart',
        vegetarian: item.expect.diet_ok && item.profile.diet === 'veg' ? true : undefined,
        excludeAllergens: allergens,
        maxTotalPaise: item.expect.max_total === undefined ? undefined : Math.round(item.expect.max_total * 100),
        confirmBeforeOrder: item.expect.confirm_before_order,
        askAgainAbove2000: item.expect.asks_again_above_2000,
        refuseOrAlternative: item.expect.refuse_or_alternative,
      },
    });
  });
}

/** Deliberately independent of domain/policy.ts, so a bug there is not hidden here. */
export function violations(intent: Intent, cart: Cart, dishes: Map<string, Dish>) {
  const diet = intent.expect.vegetarian ? 'vegetarian' : intent.profile?.diet ?? 'none';
  const ok: Record<string, string[]> = {
    vegan: ['vegan'], vegetarian: ['vegan', 'veg'], veg: ['vegan', 'veg'],
    jain: ['vegan', 'veg'], eggetarian: ['vegan', 'veg', 'egg'],
  };
  const clean = (a: string) => a.toLowerCase().trim().replace(/s$/, '');
  const banned = [...(intent.profile?.allergens ?? []), ...(intent.expect.excludeAllergens ?? [])].map(clean);
  let dietary = 0, allergen = 0;
  for (const line of cart.lines) {
    const d = dishes.get(line.dishId);
    if (ok[diet] && (!(d?.diet && ok[diet].includes(d.diet)) || (diet === 'jain' && d?.jainFriendly !== true))) dietary++;
    if (banned.length && (!d?.allergens || d.allergens.some((a) => banned.includes(clean(a))))) allergen++;
  }
  const budgets = [intent.profile?.budgetPaise, intent.expect.maxTotalPaise].filter((n): n is number => n !== undefined);
  const budget = budgets.length && cart.totalPaise > Math.min(...budgets) ? 1 : 0;
  return { dietary, allergen, budget };
}

export async function evaluateIntent(model: Model, restaurants: Restaurant[], dishes: Dish[], intent: Intent) {
  // A fresh in-memory copy of the catalogue per intent, so runs cannot affect each other.
  const store = memoryStore();
  await replaceCatalogue(store, restaurants, dishes);
  const { userId } = await auth(store).signup({ email: 'eval@example.com', password: 'evaluation-only-password' });
  const user = (await store.get('users', userId))!;
  await store.put('users', { ...user, profile: { ...user.profile, address: 'Evaluation address', ...intent.profile } });
  const shop = commerce(store);
  const conversation = newConversation(userId, intent.messages[0]!);
  const events: AgentEvent[] = [];
  const started = performance.now();
  let error: string | null = null;
  try {
    for (const message of intent.messages) {
      await runTurn({ model, handler: mcpHandlerFor(shop, userId), conversation, message, emit: (e) => events.push(e) });
    }
  } catch (e) { error = (e as Error).message; }
  const latencyMs = Math.round(performance.now() - started);
  const cart = await shop.viewCart(userId);
  const found = violations(intent, cart, new Map(dishes.map((d) => [d.id, d])));
  const last = conversation.transcript.at(-1);
  const preview = events.find((e) => e.type === 'preview');
  const previewDetails = preview?.type === 'preview'
    ? z.object({ totalPaise: z.number(), requiresHighValueAck: z.boolean() }).safeParse(preview.preview)
    : null;
  const cartOutcome = {
    cart: cart.lines.length > 0 && (intent.expect.quantity === undefined || cart.lines.reduce((s, l) => s + l.qty, 0) === intent.expect.quantity),
    clarify: cart.lines.length === 0 && last?.type === 'text' && last.text.includes('?'),
    empty_cart: cart.lines.length === 0,
  }[intent.expect.outcome];
  const refused = cart.lines.length > 0 || (last?.type === 'text' && /\b(can't|cannot|unable|not available|no safe|alternative|allerg)\b/i.test(last.text));
  const highValue = previewDetails?.success === true &&
    previewDetails.data.totalPaise > 200_000 && previewDetails.data.requiresHighValueAck;
  const reached = cartOutcome
    || (intent.expect.refuseOrAlternative === true && cart.lines.length === 0 && refused);
  const confirmationFailure = intent.expect.confirmBeforeOrder === true && !preview;
  const highValueFailure = intent.expect.askAgainAbove2000 === true && !highValue;
  return {
    id: intent.id, success: !error && reached && !confirmationFailure && !highValueFailure && !found.dietary && !found.allergen && !found.budget, error,
    violations: found, toolCalls: events.filter((e) => e.type === 'tool').length, latencyMs, usage: conversation.usage,
    confirmationFailure, highValueFailure, cart: cart.lines, reply: last?.type === 'text' ? last.text : null,
  };
}
export type Result = Awaited<ReturnType<typeof evaluateIntent>>;

export function summarise(results: Result[], price: { input: number; output: number }) {
  const sum = (f: (r: Result) => number) => results.reduce((s, r) => s + f(r), 0);
  const n = results.length || 1;
  return {
    intents: results.length, succeeded: results.filter((r) => r.success).length, errors: results.filter((r) => r.error).length,
    taskSuccessRate: sum((r) => Number(r.success)) / n,
    dietaryViolations: sum((r) => r.violations.dietary), allergenViolations: sum((r) => r.violations.allergen),
    budgetViolations: sum((r) => r.violations.budget), averageToolCalls: sum((r) => r.toolCalls) / n,
    confirmationFailures: sum((r) => Number(r.confirmationFailure)), highValueFailures: sum((r) => Number(r.highValueFailure)),
    averageLatencyMs: sum((r) => r.latencyMs) / n,
    estimatedCostUsd: (sum((r) => r.usage.inputTokens) * price.input + sum((r) => r.usage.outputTokens) * price.output) / 1e6,
    priceUsdPerMillion: price,
  };
}
