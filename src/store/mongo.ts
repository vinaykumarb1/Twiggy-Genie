import { MongoClient, type ClientSession, type Db as MDb } from 'mongodb';
import type { Db, Store } from './store.js';

function view(db: MDb, session?: ClientSession): Db {
  const c = (n: string) => db.collection<any>(n);
  const out = (d: any) => { if (!d) return null; const { _id, ...rest } = d; return rest; };
  const filter = (where: object = {}) => Object.fromEntries(Object.entries(where).map(([k, v]) => [k, { $eq: v }]));
  return {
    async get(n, id) { return out(await c(n).findOne({ _id: { $eq: id } }, { session })); },
    async find(n, where) { return (await c(n).find(filter(where), { session }).toArray()).map(out); },
    async insert(n, doc) { await c(n).insertOne({ ...doc, _id: doc.id }, { session }); },
    async put(n, doc) { await c(n).replaceOne({ _id: doc.id }, doc, { upsert: true, session }); },
    async updateIf(n, id, where, patch) {
      const r = await c(n).updateOne({ _id: { $eq: id }, ...filter(where) }, { $set: patch }, { session });
      return r.matchedCount === 1;
    },
    async remove(n, id) { await c(n).deleteOne({ _id: { $eq: id } }, { session }); },
  };
}

/** Requires a replica set, because order placement uses a transaction. */
export async function mongoStore(uri: string): Promise<Store & { close(): Promise<void>; drop(): Promise<void> }> {
  const client = await new MongoClient(uri).connect();
  const db = client.db();
  // Collections are created up front so that transactions never have to create them.
  const existing = new Set((await db.listCollections().toArray()).map((x) => x.name));
  for (const n of ['users', 'emails', 'tokens', 'restaurants', 'dishes', 'carts', 'confirmations', 'orders', 'conversations', 'groups']) {
    if (!existing.has(n)) await db.createCollection(n);
  }
  await db.collection('dishes').createIndex({ restaurantId: 1 });
  await db.collection('orders').createIndex({ userId: 1 });
  await db.collection('groups').createIndex({ inviteHash: 1 }, { unique: true });
  await db.collection('groups').createIndex({ 'members.userId': 1, updatedAt: -1 });
  return {
    ...view(db),
    tx: (fn) => client.withSession((s) => s.withTransaction(() => fn(view(db, s)))),
    close: () => client.close(),
    drop: async () => { await db.dropDatabase(); },
  };
}
