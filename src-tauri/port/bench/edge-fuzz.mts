// Seeded comparison of the interrupt and title ports with the originals, on inputs built from the
// fragments their regexes care about. Run from the repo root: npx tsx src-tauri/port/bench/edge-fuzz.mts
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
let seed = 20261130;
const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
const load = async (unit: string, file: string) => {
  const base = resolve('src-tauri/port', unit);
  return [await import(pathToFileURL(`${base}/server/${file}.ts`).href), createRequire(import.meta.url)(`${base}/rust/server-rs/index.cjs`)] as any[];
};
const odd = ['ſ', 'K', 'İ', 'ı', 'ß', 'ŉ', '\ud83d', '\ude00', '😀', ' ', ' ', '﻿', '᠎', '\u0085', '٠', '_', '-', 'é', '中', '\0'];
const ws = [' ', '  ', '\n', '\r', '\r\n', '\t', '\v'];
const esc = ['\x1b[31m', '\x1b[0m', '\x1b]0;t\x07', '\x1b]0;t\x1b\\', '\x1b]0;t', '\x1b[', '\x1b', '\x1b(B', '\x1b=', '\x07'];
const fault = ["You've hit your ", 'You’ve hit your ', 'You have hit your ', 'limit', 'limits', 'weekly ', '5-hour ', 'ſession ', 'Claude AI usage limit reached', 'Claude usage limit reached', 'rate limit', 'rate-limited', 'too many requests', 'API Error: 429', 'API Error:', '429', ' 529', '500', 'overloaded', 'ECONNRESET', 'fetch failed', 'socket hang up', '⎿ ', '■ ', '1', 'x'];
const title = ['please ', 'PLEASE', 'can you ', 'could you', 'help me ', 'i want to ', 'I NEED TO ', 'fix', 'the bug', '.', '!', '?', 'a'.repeat(59)];
const make = (pool: string[], n: number) => Array.from({ length: 1 + rnd(n) }, () => { const p = pool[rnd(pool.length)]; return rnd(12) === 0 ? p.toUpperCase() : p; }).join('');
const N = 60000;
const bad: Record<string, { count: number; first: string[] }> = {};
let hits = 0;
const check = (name: string, a: any, b: any, f: string, args: any[]) => {
  const run = (m: any) => { try { return m[f](...args); } catch (e: any) { return `THROW ${e.message}`; } };
  const x = run(a), y = run(b);
  if (x) hits++;
  if (isDeepStrictEqual(x, y)) return;
  const e = (bad[name] ??= { count: 0, first: [] });
  e.count++;
  if (e.first.length < 5) e.first.push(`${JSON.stringify(args)} node ${JSON.stringify(x)} rust ${JSON.stringify(y)}`);
};
const [io, ir] = await load('interrupt', 'interruptionDetector');
const [to, tr] = await load('title', 'sessionTitle');
for (let i = 0; i < N; i++) {
  const t = make([...fault, ...fault, ...odd, ...ws, ...esc], 7);
  check('matchFault', io, ir, 'matchFault', [rnd(40) === 0 ? 'z'.repeat(8100 + rnd(200)) + t : t]);
  check('scanChunk', io, ir, 'scanChunk', [`t${rnd(50)}`, t, i * 700]);
  const p = make([...title, ...title, ...odd, ...ws], 7);
  check('makeShortTitle', to, tr, 'makeShortTitle', [p]);
  check('buildAutoTitle', to, tr, 'buildAutoTitle', [p, [0, 1, -0, 1.5, 1e21, NaN][rnd(6)], p]);
}
process.stdout.write(`${N * 4} comparisons, ${hits} with a non-empty result\n${JSON.stringify(bad, null, 1)}\n`);
