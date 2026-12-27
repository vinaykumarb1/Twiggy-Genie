// SYNTHETIC TEST RECORDS. Never imported by the application.
import { auth } from '../src/auth.js';
import { memoryStore } from '../src/store/memory.js';
import { mongoStore } from '../src/store/mongo.js';
import type { Dish, Profile, Restaurant } from '../src/domain/types.js';
import type { Store } from '../src/store/store.js';

const restaurant = (id: string, isOpen = true): Restaurant =>
  ({ id, name: `Test ${id}`, city: 'Testville', cuisines: ['Test'], rating: 4, isOpen, lat: 0, lng: 0, prepMinutes: 15 });
const dish = (id: string, over: Partial<Dish> = {}): Dish =>
  ({ id, restaurantId: 'r1', name: `Dish ${id}`, pricePaise: 10_000, diet: 'veg', jainFriendly: true, prepMinutes: 10, allergens: [], spiceLevel: 2, available: true, ...over });

export async function seed(store: Store, email = 'a@example.com', profile: Partial<Profile> = {}) {
  const session = await auth(store).signup({ email, password: 'correct-horse-battery' });
  const user = (await store.get('users', session.userId))!;
  await store.put('users', { ...user, profile: { ...user.profile, city: 'Testville', address: '1 Test Road', location: { lat: 0, lng: 0 }, ...profile } });
  return session;
}

export async function freshStore(): Promise<Store & { close?: () => Promise<void> }> {
  let store: Store & { close?: () => Promise<void> };
  if (process.env.TEST_MONGODB_URI) {
    const url = new URL(process.env.TEST_MONGODB_URI);
    url.pathname = `/genie_test_${Math.random().toString(36).slice(2, 10)}`;
    const mongo = await mongoStore(url.toString());
    store = { ...mongo, close: async () => { await mongo.drop(); await mongo.close(); } };
  } else store = memoryStore();
  await store.put('restaurants', restaurant('r1'));
  await store.put('restaurants', restaurant('closed', false));
  for (const d of [
    dish('plain'), dish('peanut', { allergens: ['Peanuts'] }), dish('unknown', { allergens: null }),
    dish('chicken', { diet: 'nonveg', jainFriendly: false }), dish('feast', { pricePaise: 150_000 }), dish('shut', { restaurantId: 'closed' }),
  ]) await store.put('dishes', d);
  return store;
}
