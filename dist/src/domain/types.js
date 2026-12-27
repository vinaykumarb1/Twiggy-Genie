import { z } from 'zod';
export const dietPreference = z.enum(['none', 'vegetarian', 'veg', 'vegan', 'jain', 'eggetarian', 'nonveg']);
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
// Canonical catalogue shape. The dataset importer must map into this and normalise allergens.
export const restaurantSchema = z.strictObject({
    id, name: z.string(), city: z.string(), cuisines: z.array(z.string()), rating: z.number().nullable(),
    isOpen: z.boolean(), lat: z.number().nullable(), lng: z.number().nullable(), prepMinutes: z.number().nullable(),
});
export const dishSchema = z.strictObject({
    id, restaurantId: id, name: z.string(), pricePaise: paise,
    diet: z.enum(['vegan', 'veg', 'egg', 'nonveg']).nullable(), // null = unknown
    jainFriendly: z.boolean().nullable(), // null = unknown
    prepMinutes: z.number().nonnegative().nullable(),
    allergens: z.array(z.string()).nullable(), // null = unknown, [] = none declared
    spiceLevel: z.number().int().min(0).max(5).nullable(),
    available: z.boolean(),
});
