import { readFileSync } from 'node:fs';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { normaliseAllergen } from './domain/policy.js';
import { dishSchema, restaurantSchema, type Dish, type Restaurant } from './domain/types.js';
import type { Store } from './store/store.js';

/** `fields` maps our field name to the column or key in your file. */
const section = z.strictObject({ file: z.string(), root: z.string().optional(), fields: z.record(z.string(), z.string()) });
export const mappingSchema = z.strictObject({
  priceUnit: z.enum(['rupees', 'paise']),
  dietValues: z.record(z.string(), z.enum(['vegan', 'veg', 'egg', 'nonveg'])),
  spiceValues: z.record(z.string(), z.number()).optional(),
  restaurants: section, dishes: section,
});
export type Mapping = z.infer<typeof mappingSchema>;
type Row = Record<string, unknown>;

export function readRows(path: string, root?: string): Row[] {
  const text = readFileSync(path, 'utf8');
  if (path.endsWith('.csv')) return parse(text, { columns: true, skip_empty_lines: true, bom: true, trim: true });
  const json = JSON.parse(text);
  const rows = root ? json[root] : json;
  if (!Array.isArray(rows)) throw new Error(`${path}: expected an array${root ? ` at "${root}"` : ''}`);
  return rows;
}

const blank = (v: unknown) => v === undefined || v === null || v === '';
const text = (v: unknown) => (blank(v) ? '' : String(v).trim());
const number = (v: unknown) => (blank(v) ? null : Number(v));
function bool(v: unknown, fallback: boolean) {
  if (blank(v)) return fallback;
  const s = String(v).toLowerCase();
  if (['true', '1', 'yes', 'open', 'available'].includes(s)) return true;
  if (['false', '0', 'no', 'closed', 'unavailable'].includes(s)) return false;
  throw new Error(`not a yes/no value: ${v}`);
}
const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : text(v).split(/[,;|]/)).map((x) => x.trim()).filter(Boolean);
/** Blank means unknown (null). Only an explicit "none" or an empty array means no allergens. */
function allergens(v: unknown) {
  if (blank(v)) return null;
  if (typeof v === 'string' && v.trim().toLowerCase() === 'none') return [];
  return list(v).map(normaliseAllergen);
}

export function convert(mapping: Mapping, restaurantRows: Row[], dishRows: Row[]) {
  const errors: string[] = [];
  const run = <T extends { id: string }>(kind: string, rows: Row[], fields: Record<string, string>, make: (get: (k: string) => unknown) => T) => {
    for (const column of Object.values(fields)) {
      if (!rows.some((r) => column in r)) errors.push(`${kind}: no column "${column}" in the file`);
    }
    const seen = new Set<string>();
    return rows.flatMap((row, i) => {
      try {
        const item = make((k) => (fields[k] ? row[fields[k]!] : undefined));
        if (seen.has(item.id)) throw new Error(`duplicate id ${item.id}`);
        seen.add(item.id);
        return [item];
      } catch (e) {
        errors.push(`${kind} row ${i + 1}: ${(e as Error).message}`);
        return [];
      }
    });
  };

  const restaurants = run<Restaurant>('restaurants', restaurantRows, mapping.restaurants.fields, (get) => restaurantSchema.parse({
    id: text(get('id')), name: text(get('name')), city: text(get('city')), cuisines: list(get('cuisines')),
    rating: number(get('rating')), isOpen: bool(get('isOpen'), true), lat: number(get('lat')), lng: number(get('lng')),
    prepMinutes: number(get('prepMinutes')),
  }));
  const ids = new Set(restaurants.map((r) => r.id));
  const dishes = run<Dish>('dishes', dishRows, mapping.dishes.fields, (get) => {
    const rawDiet = text(get('diet'));
    const diet = rawDiet ? mapping.dietValues[rawDiet] : null;
    if (diet === undefined) throw new Error(`diet value "${rawDiet}" is not listed in dietValues`);
    const price = number(get('price'));
    if (price === null) throw new Error('missing price');
    const rawSpice = text(get('spiceLevel'));
    const dish = dishSchema.parse({
      id: text(get('id')), restaurantId: text(get('restaurantId')), name: text(get('name')),
      pricePaise: Math.round(price * (mapping.priceUnit === 'rupees' ? 100 : 1)), diet,
      jainFriendly: mapping.dishes.fields.jainFriendly && !blank(get('jainFriendly')) ? bool(get('jainFriendly'), false) : null,
      prepMinutes: number(get('prepMinutes')),
      allergens: allergens(get('allergens')),
      spiceLevel: rawSpice ? (mapping.spiceValues?.[rawSpice] ?? Number(rawSpice)) : null,
      available: bool(get('available'), true),
    });
    if (!ids.has(dish.restaurantId)) throw new Error(`unknown restaurant ${dish.restaurantId}`);
    return dish;
  });
  return { restaurants, dishes, errors };
}

/** All rows are validated before anything is written. */
export async function replaceCatalogue(store: Store, restaurants: Restaurant[], dishes: Dish[]) {
  for (const [name, items] of [['restaurants', restaurants], ['dishes', dishes]] as const) {
    const keep = new Set(items.map((x) => x.id));
    for (const item of items) await store.put(name, item);
    for (const old of await store.find(name)) if (!keep.has(old.id)) await store.remove(name, old.id);
  }
}
