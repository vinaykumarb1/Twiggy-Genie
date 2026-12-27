import type { Cart, Confirmation, Dish, GroupOrder, Order, Restaurant, Token, User } from '../domain/types.js';

import type { Conversation } from '../agent/agent.js';

export interface Collections {
  users: User; emails: { id: string; userId: string }; tokens: Token; restaurants: Restaurant;
  dishes: Dish; carts: Cart; confirmations: Confirmation; orders: Order; conversations: Conversation;
  groups: GroupOrder;
}
export type Name = keyof Collections;

export interface Db {
  get<N extends Name>(n: N, id: string): Promise<Collections[N] | null>;
  find<N extends Name>(n: N, where?: Partial<Collections[N]>): Promise<Collections[N][]>;
  /** Throws if the id already exists. */
  insert<N extends Name>(n: N, doc: Collections[N]): Promise<void>;
  put<N extends Name>(n: N, doc: Collections[N]): Promise<void>;
  /** Atomic compare-and-set. Returns false if `where` no longer matches. */
  updateIf<N extends Name>(n: N, id: string, where: Partial<Collections[N]>, patch: Partial<Collections[N]>): Promise<boolean>;
  remove(n: Name, id: string): Promise<void>;
}
export interface Store extends Db {
  /** All-or-nothing. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}
