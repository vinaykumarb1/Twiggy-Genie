import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recommendations } from '../src/domain/recommendations.js';
import { freshStore, seed } from './fixtures.js';
test('recommendations use real dishes, local time, live weather, diet and budget constraints', async () => {
    const store = await freshStore();
    const { userId } = await seed(store, 'recommendations@example.com', { defaultBudgetPaise: 20_000 });
    await store.put('dishes', {
        id: 'dosa-morning', restaurantId: 'r1', name: 'Masala Dosa', pricePaise: 15_000, diet: 'veg',
        jainFriendly: true, prepMinutes: 10, allergens: [], spiceLevel: 2, available: true,
    });
    await store.put('dishes', {
        id: 'pakora-rain', restaurantId: 'r1', name: 'Onion Pakora', pricePaise: 12_000, diet: 'veg',
        jainFriendly: true, prepMinutes: 10, allergens: [], spiceLevel: 2, available: true,
    });
    await store.put('dishes', {
        id: 'chicken-over-budget', restaurantId: 'r1', name: 'Chicken Pakora', pricePaise: 30_000, diet: 'nonveg',
        jainFriendly: false, prepMinutes: 10, allergens: [], spiceLevel: 2, available: true,
    });
    const now = new Date('2026-12-27T03:00:00.000Z');
    const result = await recommendations(store, userId, { timezone: 'Asia/Kolkata' }, {
        now: () => now,
        fetcher: async () => new Response(JSON.stringify({ current: { temperature_2m: 24, weather_code: 61, is_day: 1 } })),
    });
    assert.equal(result.timeOfDay, 'morning');
    assert.equal(result.weather?.condition, 'Rain');
    assert.equal(result.recommendations[0]?.dish.id, 'pakora-rain');
    assert.match(result.recommendations[0]?.reason ?? '', /rainy-weather/i);
    assert.ok(result.recommendations.some((item) => /morning menu/i.test(item.reason)));
    assert.ok(result.recommendations.length <= 2);
    assert.ok(result.recommendations.every((item) => item.dish.id !== 'chicken-over-budget'));
    assert.ok(result.recommendations.some((item) => item.dish.id === 'dosa-morning'));
    await store.close?.();
});
test('weather outages are explicit and do not prevent time-based food picks', async () => {
    const store = await freshStore();
    const { userId } = await seed(store, 'weather-outage@example.com', { location: { lat: 1, lng: 1 } });
    const result = await recommendations(store, userId, { timezone: 'Asia/Kolkata' }, {
        now: () => new Date('2026-12-27T03:00:00.000Z'),
        fetcher: async () => { throw new TypeError('network unavailable'); },
    });
    assert.equal(result.weather, null);
    assert.equal(result.weatherError, 'Weather service is unavailable right now.');
    assert.ok(Array.isArray(result.recommendations));
    assert.ok(result.recommendations.every((item) => !item.reason.toLowerCase().includes('weather')));
    await store.close?.();
});
