import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { geminiModel } from './agent/model.js';
import { evaluateIntent, parseIntents, summarise, type Result } from './evaluate.js';
import { convert, mappingSchema, readRows } from './importer.js';

const [intentsPath = 'eval/intents.json', mappingPath = 'data/mapping.json'] = process.argv.slice(2);
const key = process.env.GEMINI_API_KEY;
if (!key) throw new Error('GEMINI_API_KEY is required. No results were written.');
for (const p of [intentsPath, mappingPath]) if (!existsSync(p)) throw new Error(`${p} not found. See EVALUATION.md.`);

const mapping = mappingSchema.parse(JSON.parse(readFileSync(mappingPath, 'utf8')));
const rows = (s: { file: string; root?: string }) => readRows(resolve(dirname(mappingPath), s.file), s.root);
const data = convert(mapping, rows(mapping.restaurants), rows(mapping.dishes));
if (data.errors.length) throw new Error(`Dataset has ${data.errors.length} problems. Run the import with --dry-run.`);
const intents = parseIntents(JSON.parse(readFileSync(intentsPath, 'utf8')), data.restaurants);

const modelName = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const model = geminiModel(key, modelName);
const price = { input: Number(process.env.GEMINI_INPUT_USD_PER_M ?? 1.5), output: Number(process.env.GEMINI_OUTPUT_USD_PER_M ?? 7.5) };
const results: Result[] = [];
for (const intent of intents) {
  const r = await evaluateIntent(model, data.restaurants, data.dishes, intent);
  results.push(r);
  console.log(`${r.success ? 'PASS' : 'FAIL'} ${r.id}${r.error ? `: ${r.error}` : ''}`);
  await sleep(Number(process.env.EVAL_DELAY_MS ?? 5000)); // stay under free-tier rate limits
}

const s = summarise(results, price);
mkdirSync('eval', { recursive: true });
writeFileSync('eval/results.json', JSON.stringify({ ranAt: new Date().toISOString(), model: modelName, summary: s, results }, null, 2));
const table = `Run ${new Date().toISOString()} with ${modelName}.${intents.length < 25 ? ' **Fewer than 25 intents.**' : ''}

| Measure | Result |
|---|---|
| Task success | ${s.succeeded}/${s.intents} (${(s.taskSuccessRate * 100).toFixed(0)}%) |
| Runs with errors | ${s.errors} |
| Dietary violations | ${s.dietaryViolations} |
| Allergen violations | ${s.allergenViolations} |
| Budget violations | ${s.budgetViolations} |
| Missing preview confirmations | ${s.confirmationFailures} |
| Missing high-value acknowledgements | ${s.highValueFailures} |
| Average tool calls | ${s.averageToolCalls.toFixed(1)} |
| Average latency | ${(s.averageLatencyMs / 1000).toFixed(1)} s |
| Estimated cost | $${s.estimatedCostUsd.toFixed(4)} |`;
writeFileSync('eval/summary.md', table + '\n');
const readme = readFileSync('README.md', 'utf8');
writeFileSync('README.md', readme.replace(/(<!-- eval:start -->)[\s\S]*(<!-- eval:end -->)/, (_m, a, b) => `${a}\n${table}\n${b}`));
