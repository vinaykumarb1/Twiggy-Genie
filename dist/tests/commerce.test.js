import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { commerce, CONFIRMATION_TTL_MS } from '../src/domain/commerce.js';
import { freshStore, seed } from './fixtures.js';
const code = (c) => (e) => e.code === c;
let store;
let shop;
let clock;
let me;
beforeEach(async () => {
    store = await freshStore();
    clock = 1_000_000;
    shop = commerce(store, { now: () => clock });
    me = (await seed(store)).userId;
});
afterEach(async () => { await store.close?.(); });
const add = (dishId, quantity = 1) => shop.updateCart(me, { mode: 'add', dishId, quantity });
const setProfile = async (patch) => {
    const u = (await store.get('users', me));
    await store.put('users', { ...u, profile: { ...u.profile, ...patch } });
};
describe('safety rules', () => {
    test('profile allergens block matching and unknown dishes', async () => {
        await setProfile({ allergens: ['peanut'] });
        await assert.rejects(add('peanut'), code('POLICY_VIOLATION'));
        await assert.rejects(add('unknown'), code('POLICY_VIOLATION'));
        assert.equal((await shop.viewCart(me)).lines.length, 0);
    });
    test('diet, closed restaurant and budget are enforced', async () => {
        await setProfile({ diet: 'vegetarian', defaultBudgetPaise: 30_000 });
        await assert.rejects(add('chicken'), code('POLICY_VIOLATION'));
        await assert.rejects(add('shut'), code('POLICY_VIOLATION'));
        await assert.rejects(add('plain', 4), code('POLICY_VIOLATION'));
    });
    test('Jain profiles require known Jain-friendly vegetarian dishes', async () => {
        await setProfile({ diet: 'jain' });
        await add('plain');
        await assert.rejects(add('chicken'), code('POLICY_VIOLATION'));
        await store.put('dishes', { ...(await store.get('dishes', 'plain')), jainFriendly: null });
        await assert.rejects(add('plain'), code('POLICY_VIOLATION'));
    });
    test('a request cannot raise the stored budget', async () => {
        await setProfile({ defaultBudgetPaise: 15_000 });
        await assert.rejects(shop.updateCart(me, { mode: 'add', dishId: 'plain', quantity: 2, budgetPaise: 90_000 }), code('POLICY_VIOLATION'));
    });
    test('a later call cannot raise the order budget', async () => {
        await shop.updateCart(me, { mode: 'add', dishId: 'plain', budgetPaise: 15_000 });
        await assert.rejects(shop.updateCart(me, { mode: 'add', dishId: 'plain', budgetPaise: 90_000 }), code('POLICY_VIOLATION'));
    });
    test('search only returns dishes that pass', async () => {
        const [hit] = await shop.search(me, { excludeAllergens: ['peanuts'], vegetarianOnly: true, maxPricePaise: 20_000, maxEtaMinutes: 30 });
        assert.deepEqual(hit.dishes.map((d) => d.id), ['plain']);
    });
    test('delivery ETA uses dish prep time and filters dishes against the requested limit', async () => {
        await setProfile({ location: { lat: 0, lng: 0 } });
        await store.put('restaurants', { ...(await store.get('restaurants', 'r1')), prepMinutes: null });
        await store.put('dishes', { ...(await store.get('dishes', 'plain')), prepMinutes: 25 });
        const [result] = await shop.search(me, { query: 'plain', maxEtaMinutes: 25 });
        assert.equal(result.restaurant.etaMinutes, 25);
        assert.equal(result.dishes[0].etaMinutes, 25);
        assert.deepEqual(await shop.search(me, { query: 'plain', maxEtaMinutes: 24 }), []);
    });
    test('"make it two" sets the quantity', async () => {
        await add('plain');
        assert.equal((await shop.updateCart(me, { mode: 'set', dishId: 'plain', quantity: 2 })).totalPaise, 20_000);
    });
});
describe('catalogue search', () => {
    test('generic availability questions search broadly instead of matching generic words', async () => {
        const results = await shop.search(me, { query: 'Tell me which restaurants are available?' });
        assert.deepEqual(results.map((r) => r.restaurant.id), ['r1']);
    });
    test('common city aliases match the catalogue city', async () => {
        await store.put('restaurants', { ...(await store.get('restaurants', 'r1')), city: 'Bengaluru' });
        await setProfile({ city: 'Bangalore' });
        const results = await shop.search(me, {});
        assert.deepEqual(results.map((r) => r.restaurant.id), ['r1']);
    });
});
describe('order confirmation', () => {
    const previewed = async () => { await add('plain'); return (await shop.preview(me)).confirmationId; };
    test('places once; replay is rejected', async () => {
        const confirmationId = await previewed();
        assert.equal((await shop.place(me, { confirmationId })).orders[0].status, 'PLACED');
        await assert.rejects(shop.place(me, { confirmationId }), code('CONFIRMATION_USED'));
    });
    test('concurrent calls create exactly one order', async () => {
        const confirmationId = await previewed();
        const results = await Promise.allSettled([1, 2, 3, 4, 5].map(() => shop.place(me, { confirmationId })));
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal((await shop.orders(me)).length, 1);
    });
    test('another user cannot use it', async () => {
        const confirmationId = await previewed();
        const other = (await seed(store, 'b@example.com')).userId;
        await assert.rejects(shop.place(other, { confirmationId }), code('CONFIRMATION_INVALID'));
    });
    test('expires', async () => {
        const confirmationId = await previewed();
        clock += CONFIRMATION_TTL_MS;
        await assert.rejects(shop.place(me, { confirmationId }), code('CONFIRMATION_EXPIRED'));
    });
    test('cart change invalidates it', async () => {
        const confirmationId = await previewed();
        await add('plain');
        await assert.rejects(shop.place(me, { confirmationId }), code('CART_CHANGED'));
    });
    test('price change invalidates it', async () => {
        const confirmationId = await previewed();
        await store.put('dishes', { ...(await store.get('dishes', 'plain')), pricePaise: 12_000 });
        await assert.rejects(shop.place(me, { confirmationId }), code('CART_CHANGED'));
    });
    test('allergy added after preview blocks placement', async () => {
        await add('peanut');
        const { confirmationId } = await shop.preview(me);
        await setProfile({ allergens: ['peanuts'] });
        await assert.rejects(shop.place(me, { confirmationId }), code('POLICY_VIOLATION'));
    });
    test('above ₹2,000 needs a second acknowledgement', async () => {
        await add('feast', 2);
        const p = await shop.preview(me);
        assert.equal(p.requiresHighValueAck, true);
        await assert.rejects(shop.place(me, { confirmationId: p.confirmationId }), code('HIGH_VALUE_ACK_REQUIRED'));
        // The failed attempt must not have consumed the confirmation.
        await shop.place(me, { confirmationId: p.confirmationId, acknowledgeHighValue: true });
    });
    test('multi-restaurant cart previews and places one order per restaurant atomically', async () => {
        await setProfile({ defaultBudgetPaise: 15_000, address: '1 Test Road' });
        await store.put('restaurants', {
            id: 'r2', name: 'Other Test Restaurant', city: 'Testville', cuisines: ['Test'], rating: 4,
            isOpen: true, lat: 0, lng: 0, prepMinutes: 15,
        });
        await store.put('dishes', {
            id: 'other', restaurantId: 'r2', name: 'Other dish', pricePaise: 10_000, diet: 'veg',
            jainFriendly: true, prepMinutes: 10, allergens: [], spiceLevel: 2, available: true,
        });
        await add('plain');
        await add('other');
        const cart = await shop.viewCart(me);
        assert.equal(cart.restaurants.length, 2);
        assert.equal(cart.totalPaise, 20_000);
        assert.ok(cart.restaurants.every((group) => group.totalPaise <= 15_000));
        const preview = await shop.preview(me);
        assert.equal(preview.restaurants.length, 2);
        const placed = await shop.place(me, { confirmationId: preview.confirmationId });
        assert.equal(placed.orders.length, 2);
        assert.deepEqual(placed.orders.map((o) => o.restaurantId).sort(), ['r1', 'r2']);
        assert.equal((await shop.viewCart(me)).lines.length, 0);
        assert.equal((await shop.orders(me)).length, 2);
    });
});
describe('orders', () => {
    test('lifecycle, cancellation window and ownership', async () => {
        await add('plain');
        const order = (await shop.place(me, { confirmationId: (await shop.preview(me)).confirmationId })).orders[0];
        const other = (await seed(store, 'b@example.com')).userId;
        await assert.rejects(shop.track(other, order.id), code('ORDER_NOT_FOUND'));
        await assert.rejects(shop.cancel(other, order.id), code('ORDER_NOT_FOUND'));
        clock += 120_000;
        assert.equal((await shop.track(me, order.id)).status, 'PREPARING');
        await assert.rejects(shop.cancel(me, order.id), code('CANNOT_CANCEL'));
        clock += 600_000;
        assert.equal((await shop.track(me, order.id)).status, 'DELIVERED');
    });
});
