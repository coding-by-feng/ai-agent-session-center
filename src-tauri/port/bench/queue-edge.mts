import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const base = process.argv[2];
const o: any = await import(pathToFileURL(base + '/server/sessionQueueCodec.ts').href);
const r: any = createRequire(import.meta.url)(base + '/rust/server-rs/index.cjs');
const S = '\u{10FFFD}';
const row = (items: string) => [{ session_id: 's', items, automation: null, updated_at: 1 }];
const cases: [string, string, any[]][] = [
  ['sentinel+hex in stored text', 'decodeQueueRow', row(JSON.stringify([S + 'abcd']))],
  ['sentinel+n in stored text', 'decodeQueueRow', row(JSON.stringify([S + 'n5']))],
  ['sentinel+hex encoded', 'encodeQueue', [[S + 'abcd'], null]],
  ['sentinel+n encoded', 'encodeQueue', [[S + 'n5'], null]],
  ['lone surrogate key decoded', 'decodeQueueRow', row('[{"\\ud800":1}]')],
  ['lone surrogate key encoded', 'encodeQueue', [[{ '\ud800': 1 }], null]],
  ['lone surrogate value', 'decodeQueueRow', row('["\\ud800x"]')],
  ['raw lone surrogate value', 'decodeQueueRow', row('["\ud800x"]')],
  ['escaped high + raw low', 'decodeQueueRow', row('["\\ud83d\ude00"]')],
  ['1e400 and -0', 'decodeQueueRow', row('[1e400,-0,12345678901234567890]')],
  ['__proto__ key', 'decodeQueueRow', row('[{"__proto__":1}]')],
  ['integer-like keys', 'encodeQueue', [[{ b: 1, 2: 1, 1: 1 }], null]],
  ['item text looks like marker', 'decodeQueueRow', row('[{"$undefined":true},{"$num":"NaN"}]')],
  ['string row', 'decodeQueueRow', ['abc']],
  ['images length "0"', 'appendPausedItem', [[], 's', 't', 1, { length: '0' }]],
  ['images length "abc"', 'appendPausedItem', [[], 's', 't', 1, { length: 'abc' }]],
  ['images length [5]', 'appendPausedItem', [[], 's', 't', 1, { length: [5] }]],
  ['images primitive elements', 'appendPausedItem', [[], 's', 't', 1, ['ab', 5]]],
];
const run = (m: any, f: string, a: any[]) => { try { return m[f](...structuredClone(a)); } catch (e: any) { return 'THROW ' + e.message; } };
const { isDeepStrictEqual, inspect } = await import('node:util');
let bad = 0;
for (const [name, f, a] of cases) {
  const x = run(o, f, a), y = run(r, f, a), ok = isDeepStrictEqual(x, y);
  if (!ok) bad++;
  process.stdout.write(`${ok ? 'same' : 'DIFF'}  ${name}${ok ? '' : `\n      node ${inspect(x, { depth: 5, breakLength: 200 })}\n      rust ${inspect(y, { depth: 5, breakLength: 200 })}`}\n`);
}
process.stdout.write(`${bad} of ${cases.length} differ\n`);
