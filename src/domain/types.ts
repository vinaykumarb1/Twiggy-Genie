import { z } from 'zod';

export const dietPreference = z.enum(['none', 'vegetarian', 'veg', 'vegan', 'jain', 'eggetarian', 'nonveg']);
export type DietPreference = z.infer<typeof dietPreference>;
export const allergenList = z.array(z.string().trim().min(1).max(40)).max(30);
const id = z.string().min(1).max(100);
const paise = z.number().int().nonnegative();

export const profileSchema = z.strictObject({
  diet: dietPreference,
  allergens: allergenList,
  city: z.string().max(80),
  address: z.string().max(300),
  defaultBudgetPaise: paise.nullable(),
  location: z.strictObject({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable(),
});
export type Profile = z.infer<typeof profileSchema>;

// Canonical catalogue shape. The dataset importer must map into this and normalise allergens.
export const restaurantSchema = z.strictObject({
  id, name: z.string(), city: z.string(), cuisines: z.array(z.string()), rating: z.number().nullable(),
  isOpen: z.boolean(), lat: z.number().nullable(), lng: z.number().nullable(), prepMinutes: z.number().nullable(),
});
export type Restaurant = z.infer<typeof restaurantSchema>;

export const dishSchema = z.strictObject({
  id, restaurantId: id, name: z.string(), pricePaise: paise,
  diet: z.enum(['vegan', 'veg', 'egg', 'nonveg']).nullable(), // null = unknown
  jainFriendly: z.boolean().nullable(), // null = unknown
  prepMinutes: z.number().nonnegative().nullable(),
  allergens: z.array(z.string()).nullable(), // null = unknown, [] = none declared
  spiceLevel: z.number().int().min(0).max(5).nullable(),
  available: z.boolean(),
});
export type Dish = z.infer<typeof dishSchema>;

export interface User { id: string; email: string; passwordHash: string; profile: Profile }
export interface Token { id: string; userId: string; expiresAt: number }
export interface Cart {
  id: string; // equals the owner's user id
  restaurantId: string | null; // Set only when the cart has a single restaurant.
  lines: { dishId: string; qty: number; restaurantId?: string }[];
  // Checkout restrictions. They only ever tighten the stored profile.
  budgetPaise: number | null;
  excludeAllergens: string[];
  vegetarianOnly: boolean;
  jainOnly: boolean;
  version: number;
}
export interface Confirmation { id: string; userId: string; fingerprint: string; expiresAt: number; consumedAt: number | null; groupId?: string }
export interface OrderLine { dishId: string; name: string; qty: number; unitPricePaise: number }
export interface GroupMember { userId: string; displayName: string; joinedAt: number }
export interface GroupItem { dishId: string; userId: string; qty: number }
export interface GroupOrder {
  id: string; ownerId: string; title: string; city: string; inviteHash: string;
  createdAt: number; updatedAt: number; expiresAt: number; version: number;
  status: 'OPEN' | 'PLACED'; members: GroupMember[]; items: GroupItem[]; orderIds: string[];
}
export interface OrderContributor { displayName: string; qty: number }
export interface Order {
  id: string; userId: string; restaurantId: string; restaurantName: string; address: string;
  lines: OrderLine[]; totalPaise: number; etaMinutes: number | null; placedAt: number; cancelledAt: number | null;
  groupId?: string; contributors?: OrderContributor[];
}
