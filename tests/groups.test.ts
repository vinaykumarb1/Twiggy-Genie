import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { groupOrders } from '../src/domain/groups.js';
import { freshStore, seed } from './fixtures.js';

let base: string;
let ownerToken: string;
let guestToken: string;
let strangerToken: string;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let store: Awaited<ReturnType<typeof freshStore>>;
before(async () => {
  store = await freshStore();
  ownerToken = (await seed(store, 'group-owner@example.com', { diet: 'vegetarian' })).token;
  guestToken = (await seed(store, 'group-guest@example.com')).token;
  strangerToken = (await seed(store, 'group-stranger@example.com')).token;
  server = createApp(store).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await store.close?.(); });

const request = (path: string, token: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });

test('friends join a persistent shared cart; only its owner can check out', async () => {
  const create = await request('/api/groups', ownerToken, { title: 'Lunch crew', displayName: 'Vinay' });
  assert.equal(create.status, 201);
  const created = await create.json() as { id: string; inviteCode: string };
  const joined = await request('/api/groups/join', guestToken, { inviteCode: created.inviteCode, displayName: 'Asha' });
  assert.equal(joined.status, 200);

  assert.equal((await request(`/api/groups/${created.id}/items`, ownerToken, { mode: 'add', dishId: 'plain', quantity: 2 })).status, 200);
  assert.equal((await request(`/api/groups/${created.id}/items`, guestToken, { mode: 'add', dishId: 'plain' })).status, 200);
  const groupResponse = await request(`/api/groups/${created.id}`, guestToken);
  const group = await groupResponse.json() as { totalPaise: number; items: Array<{ qty: number; isMine: boolean }>; contributions: Array<{ displayName: string; itemCount: number }> };
  assert.equal(group.totalPaise, 30_000);
  assert.deepEqual(group.items.map((item) => [item.qty, item.isMine]), [[2, false], [1, true]]);
  assert.deepEqual(group.contributions.map((member) => [member.displayName, member.itemCount]), [['Vinay', 2], ['Asha', 1]]);

  assert.equal((await request(`/api/groups/${created.id}/preview`, guestToken, {})).status, 403);
  assert.equal((await request(`/api/groups/${created.id}`, strangerToken)).status, 404);
  const previewResponse = await request(`/api/groups/${created.id}/preview`, ownerToken, {});
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json() as { confirmationId: string; totalPaise: number };
  const placedResponse = await request(`/api/groups/${created.id}/orders`, ownerToken, { confirmationId: preview.confirmationId });
  assert.equal(placedResponse.status, 201);
  const placed = await placedResponse.json() as { orders: Array<{ groupId?: string; lines: Array<{ qty: number }>; contributors?: Array<{ displayName: string; qty: number }> }> };
  assert.equal(placed.orders.length, 1);
  assert.equal(placed.orders[0]?.groupId, created.id);
  assert.equal(placed.orders[0]?.lines[0]?.qty, 3);
  assert.deepEqual(placed.orders[0]?.contributors, [{ displayName: 'Vinay', qty: 2 }, { displayName: 'Asha', qty: 1 }]);
  assert.equal((await request(`/api/groups/${created.id}/orders`, ownerToken, { confirmationId: preview.confirmationId })).status, 409);
});

test('group additions enforce each member profile and closed restaurant status', async () => {
  const allergyToken = (await seed(store, 'group-allergy@example.com', { allergens: ['peanuts'] })).token;
  const created = await (await request('/api/groups', ownerToken, { displayName: 'Vinay' })).json() as { id: string; inviteCode: string };
  await request('/api/groups/join', allergyToken, { inviteCode: created.inviteCode, displayName: 'Allergy-aware friend' });
  const allergen = await request(`/api/groups/${created.id}/items`, allergyToken, { mode: 'add', dishId: 'peanut' });
  assert.equal(allergen.status, 409);
  assert.match(((await allergen.json()) as { message: string }).message, /peanut/i);
  const closed = await request(`/api/groups/${created.id}/items`, ownerToken, { mode: 'add', dishId: 'shut' });
  assert.equal(closed.status, 409);
  assert.match(((await closed.json()) as { message: string }).message, /closed/i);
});

test('rotated invites are revoked and group invitations expire', async () => {
  const isolated = await freshStore();
  const owner = await seed(isolated, 'group-expiry-owner@example.com');
  const guest = await seed(isolated, 'group-expiry-guest@example.com');
  let timestamp = 10_000;
  const groups = groupOrders(isolated, { now: () => timestamp });
  const group = await groups.create(owner.userId, { displayName: 'Owner' });
  const rotated = await groups.rotateInvite(owner.userId, group.id);
  await assert.rejects(groups.join(guest.userId, { inviteCode: group.inviteCode, displayName: 'Guest' }), { code: 'INVITE_INVALID' });
  timestamp = rotated.expiresAt;
  await assert.rejects(groups.join(guest.userId, { inviteCode: rotated.inviteCode, displayName: 'Guest' }), { code: 'GROUP_EXPIRED' });
  await isolated.close?.();
});
