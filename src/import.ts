import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { convert, mappingSchema, readRows, replaceCatalogue } from './importer.js';
import { mongoStore } from './store/mongo.js';

const [mappingPath = 'data/mapping.json', flag] = process.argv.slice(2);
const mapping = mappingSchema.parse(JSON.parse(readFileSync(mappingPath, 'utf8')));
const rows = (s: { file: string; root?: string }) => readRows(resolve(dirname(mappingPath), s.file), s.root);
const { restaurants, dishes, errors } = convert(mapping, rows(mapping.restaurants), rows(mapping.dishes));

const unknown = dishes.filter((d) => d.allergens === null).length;
console.log(`${restaurants.length} restaurants, ${dishes.length} dishes, ${unknown} dishes with unknown allergens`);
console.log(`Open: ${restaurants.filter((r) => r.isOpen).length}. With coordinates: ${restaurants.filter((r) => r.lat !== null).length}.`);
if (errors.length) {
  console.error(`${errors.length} problems, nothing imported:\n${errors.slice(0, 20).join('\n')}`);
  process.exit(1);
}
if (flag === '--dry-run') process.exit(0);
if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
const store = await mongoStore(process.env.MONGODB_URI);
await replaceCatalogue(store, restaurants, dishes);
await store.close();
console.log('Imported.');
