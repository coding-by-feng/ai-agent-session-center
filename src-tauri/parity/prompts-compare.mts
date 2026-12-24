// The prompt route's rules: zod 4 with promptRouter.ts's body schema (copied below; the run stops if the source no
// longer holds it), and Node's own cleanPromptText, isBarePickerCommand, submitRetryDecision, retriesElapsed,
// mayConfirmSubmit, submitDelayFor, unknownCommandNeedle, the unknown-command watch's test, the request digests and
// createPromptKeyCache, against server/src/prompt_rules.rs on random inputs (control characters, CRLF, unicode
// white space, slash commands, bodies of every wrong shape, timelines of cache use).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const [bin, cases, seed, root] = process.argv.slice(2);
const R = await import(`${root}/server/promptRouter.ts`);
const S = await import(`${root}/server/promptSubmit.ts`);
const C = await import(`${root}/src/lib/submitConfirm.ts`);
const T = await import(`${root}/src/lib/terminalSend.ts`);
const A = await import(`${root}/src/lib/ansi.ts`);
const source = readFileSync(`${root}/server/promptRouter.ts`, 'utf8');
const submitSource = readFileSync(`${root}/server/promptSubmit.ts`, 'utf8');
for (const [text, part] of [
  [source, `const promptBodySchema = z.object({
  text: z.string().max(MAX_PROMPT_TEXT).default('').transform(cleanPromptText),
  images: z.array(z.string().max(80)).max(MAX_PROMPT_IMAGES).default([]),
  mode: z.enum(['now', 'interrupt']).default('now'),
  key: z.string().min(8).max(64).regex(PROMPT_KEY_RE, 'Letters, digits and . _ : - only'),
}).refine((b) => b.text.trim() !== '' || b.images.length > 0, { message: 'Type a prompt', path: ['text'] });`],
  [source, 'const PROMPT_KEY_RE = /^[A-Za-z0-9._:-]+$/;'],
  [source, "return createHash('sha256').update(JSON.stringify([terminalId, text, images, mode])).digest('hex');"],
  [source, "return createHash('sha256').update(JSON.stringify([text, images, mode])).digest('hex');"],
  [submitSource, "if (stripAnsi(raw).replace(/\\s+/g, '').toLowerCase().includes(needle)) {"],
] as const) {
  if (!text.includes(part)) { console.log(`the source no longer holds: ${part.slice(0, 80)}`); process.exit(1); }
}
const promptBodySchema = z.object({
  text: z.string().max(R.MAX_PROMPT_TEXT).default('').transform(R.cleanPromptText),
  images: z.array(z.string().max(80)).max(R.MAX_PROMPT_IMAGES).default([]),
  mode: z.enum(['now', 'interrupt']).default('now'),
  key: z.string().min(8).max(64).regex(/^[A-Za-z0-9._:-]+$/, 'Letters, digits and . _ : - only'),
}).refine((b) => b.text.trim() !== '' || b.images.length > 0, { message: 'Type a prompt', path: ['text'] });
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const PIECES = ['a', 'Hi', ' ', '\t', '\n', '\r\n', '\r', '\x07', '\x1b', '\x7f', '\x85', '\x9f', ' ', ' ', '﻿', '　', '😀', 'é', '/', '/model', '/Model', '/mcp', '/foo-bar:x', '/9x', 'x'.repeat(70), '\x1b[31m', 'Unknown command: /foo', '\x1b]0;t\x07'];
const textOf = (n = rnd(6)): string => Array.from({ length: n }, () => pick(PIECES)).join('');
const odd = (): unknown => pick([null, 1, true, [], {}, 'x', { length: 3 }]);
const KEYS = ['abcdefgh', 'k-1.2_3:4', 'short', 'x'.repeat(64), 'x'.repeat(65), 'bad key!', '', 'ключ-ключ-1', '12345678'];
function body(): unknown {
  if (rnd(12) === 0) return pick([undefined, [], ['x'], null]);
  const o: Record<string, unknown> = {};
  if (rnd(4)) o.text = rnd(8) ? textOf() : pick([odd(), 'x'.repeat(65_537), ' \n ']);
  if (rnd(3) === 0) o.images = rnd(5) ? Array.from({ length: pick([0, 1, 2, 10, 11]) }, () => (rnd(8) ? `queue-img-${rnd(99)}-a.png` : pick([1, 'x'.repeat(81), null]))) : odd();
  if (rnd(3) === 0) o.mode = pick(['now', 'interrupt', 'later', 1, null]);
  if (rnd(8)) o.key = rnd(8) ? pick(KEYS) : odd();
  return o;
}
function node(c: unknown[]): unknown {
  const [kind] = c as [string];
  switch (kind) {
    case 'body': {
      const r = promptBodySchema.safeParse(c[1]);
      return r.success ? r.data : { error: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
    }
    case 'clean': return R.cleanPromptText(c[1] as string);
    case 'picker': return R.isBarePickerCommand(c[1] as string);
    case 'retry': return C.submitRetryDecision({ terminalId: 't', enterAt: c[1] as number, attempts: c[2] as number }, { now: c[3] as number, status: c[4] as string, terminalId: c[5] ? 't' : 'u', userCancelled: c[6] as boolean, autoEnter: true });
    case 'elapsed': return C.retriesElapsed(c[1] as number);
    case 'confirm': return C.mayConfirmSubmit(c[1] as string, true);
    case 'delay': return T.submitDelayFor(c[1] as number);
    case 'needle': return S.unknownCommandNeedle(c[1] as string);
    case 'says': return A.stripAnsi(c[1] as string).replace(/\s+/g, '').toLowerCase().includes(c[2] as string);
    case 'digest': return [sha([c[1], c[2], c[3], c[4]]), sha([c[2], c[3], c[4]])];
    case 'cache': {
      let at = 0;
      const cache = S.createPromptKeyCache<number>({ ttlMs: c[1] as number, max: c[2] as number, now: () => at });
      const seen: unknown[] = [];
      for (const [op, key, when] of c[3] as [string, string, number][]) {
        at = when;
        if (op === 'set') cache.set(key, when); else seen.push(cache.get(key) ?? null);
      }
      return seen;
    }
  }
  return null;
}
function input(): unknown[] {
  switch (rnd(10)) {
    case 0: case 1: case 2: { const b = body(); return b === undefined ? ['body'] : ['body', b]; }
    case 3: return ['clean', textOf(rnd(12))];
    case 4: return ['picker', textOf(rnd(3))];
    case 5: return rnd(2)
      ? ['retry', rnd(1000), rnd(7), rnd(100_000), pick(['waiting', 'idle', 'working', 'prompting', 'ended', 'approval']), rnd(6) > 0, rnd(6) === 0]
      : ['elapsed', pick([0, 2999, 3000, 8000, 59_999, 60_000, 90_000])];
    case 6: return rnd(2) ? ['confirm', textOf(3)] : ['delay', rnd(12)];
    case 7: return rnd(2) ? ['needle', textOf(3)] : ['says', textOf(5) + pick(['', 'Unknown\x1b[1m command:\r\n /Foo', 'unknown command: /model']), pick(['unknowncommand:/foo', 'unknowncommand:/model'])];
    case 8: return ['digest', pick(['term-1', '', 'tΩ']), textOf(), Array.from({ length: rnd(3) }, () => `queue-img-${rnd(9)}-a.png`), pick(['now', 'interrupt'])];
    default: {
      let at = 0;
      const ops = Array.from({ length: rnd(12) }, () => { at += rnd(4) * 100; return [pick(['set', 'get', 'get']), pick(['a', 'b', 'c', 'd']), at]; });
      return ['cache', pick([150, 300, 1000]), pick([1, 2, 3, 10]), ops];
    }
  }
}

const lines: string[] = [];
const want: string[] = [];
const seen = new Set<string>();
for (let i = 0; i < Number(cases); i++) {
  const c = input();
  lines.push(JSON.stringify(c));
  const w = node(c);
  want.push(JSON.stringify(w));
  seen.add(c[0] === 'body' ? `body:${w && typeof w === 'object' && 'error' in w ? 'refused' : 'ok'}` : `${c[0]}:${JSON.stringify(w).slice(0, 12)}`);
}
const run = spawnSync(bin, { input: lines.join('\n') + '\n', maxBuffer: 1 << 30 });
const got = run.stdout.toString().trimEnd().split('\n');
let bad = 0;
for (let i = 0; i < want.length; i++) {
  if (got[i] !== want[i]) {
    if (bad++ < 6) console.log(`DIFFER ${lines[i].slice(0, 300)}\n node ${want[i].slice(0, 300)}\n rust ${got[i]?.slice(0, 300)}`);
  }
}
const missing = ['body:ok', 'body:refused', 'picker:true', 'retry:"give-up"', 'retry:"retry"', 'retry:"wait"', 'retry:"done"', 'says:true', 'needle:null'].filter((k) => !seen.has(k));
if (missing.length) { console.log(`never reached: ${missing.join(', ')}`); bad++; }
console.log(bad ? `${bad} of ${want.length} DIFFER` : `${want.length} match (${seen.size} outcomes reached)`);
process.exit(bad ? 1 : 0);
