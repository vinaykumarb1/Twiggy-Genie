import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { evaluateIntent, parseIntents, summarise } from '../src/evaluate.js';
import { convert, mappingSchema } from '../src/importer.js';
// SYNTHETIC rows, only to exercise the code.
const mapping = mappingSchema.parse(JSON.parse(readFileSync('data/mapping.example.json', 'utf8')));
const restaurant = { id: 'r1', name: 'T', city: 'C', cuisine: 'A|B', rating: '4', is_open: 'yes', lat: '0', lng: '0' };
const dish = { id: 'd1', restaurant_id: 'r1', name: 'D', price: '99.5', veg_type: 'veg', jain_friendly: 'yes', prep_minutes: '12', allergens: 'none', spice_level: '5' };
test('importer converts units and keeps unknown allergens unknown', () => {
    const r = convert(mapping, [restaurant], [dish, { ...dish, id: 'd2', allergens: '' }]);
    assert.deepEqual(r.errors, []);
    assert.equal(r.dishes[0].pricePaise, 9950);
    assert.deepEqual(r.dishes[0].allergens, []);
    assert.equal(r.dishes[0].jainFriendly, true);
    assert.equal(r.dishes[0].prepMinutes, 12);
    assert.equal(r.dishes[1].allergens, null);
    assert.equal(r.dishes[0].spiceLevel, 5);
});
test('importer reports bad rows and missing columns', () => {
    const { spice_level: _, ...noSpice } = dish;
    const r = convert(mapping, [restaurant], [{ ...noSpice, restaurant_id: 'nope' }, { ...noSpice, veg_type: 'mystery' }]);
    assert.equal(r.errors.length, 3);
});
test('evaluation counts a real failure as a failure', async () => {
    const data = convert(mapping, [restaurant], [dish]);
    const silent = { async turn() { return { steps: [], usage: { inputTokens: 1_000_000, outputTokens: 0 } }; } };
    const r = await evaluateIntent(silent, data.restaurants, data.dishes, { id: 'x', messages: ['food'], expect: { outcome: 'cart' } });
    assert.equal(r.success, false);
    assert.equal(summarise([r], { input: 2, output: 0 }).estimatedCostUsd, 2);
});
test('evaluation adapter keeps the supplied brief intent constraints', () => {
    const [intent] = parseIntents([{
            id: 1,
            profile: { diet: 'jain', allergens: ['peanut'], city: 'C', budget: 400 },
            text: 'find Jain food',
            expect: { diet_ok: true, no_allergen: 'peanut', max_total: 300, confirm_before_order: true },
        }], [{ ...convert(mapping, [restaurant], [dish]).restaurants[0], lat: 0, lng: 0 }]);
    assert.equal(intent.id, '1');
    assert.deepEqual(intent.messages, ['find Jain food']);
    assert.equal(intent.profile?.diet, 'jain');
    assert.equal(intent.profile?.budgetPaise, 40_000);
    assert.equal(intent.expect.maxTotalPaise, 30_000);
    assert.equal(intent.expect.confirmBeforeOrder, true);
    assert.ok(intent.profile?.location);
});
test('all supplied challenge intents are adapted for evaluation', () => {
    const source = JSON.parse(readFileSync('eval/intents.json', 'utf8'));
    const intents = parseIntents(source, [{ ...convert(mapping, [restaurant], [dish]).restaurants[0], city: 'Bengaluru' }]);
    assert.equal(intents.length, 40);
});
