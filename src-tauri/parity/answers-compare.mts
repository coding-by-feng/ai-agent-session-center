// The answer route's rules: zod 4 with requestAnswer.ts's AnswerSchema (copied below; the run stops if the source no
// longer holds it), and Node's own answerKeysFor and cleanTypedAnswer, against server/src/answer_rules.rs on random
// requests (Claude and Codex permissions, single, multi and tabbed questions, timer, notification and ambiguous
// waits) and random answers (every choice, picks out of range or repeated, typed answers with control characters).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const [bin, cases, seed, root] = process.argv.slice(2);
const K = await import(`${root}/server/answerKeys/index.ts`);
const CL = await import(`${root}/server/answerKeys/claude.ts`);
const source = readFileSync(`${root}/server/requestAnswer.ts`, 'utf8');
const part = `const AnswerSchema = z
  .object({
    choice: z.enum(['allow_once', 'allow_always', 'deny', 'option', 'options', 'answers']),
    optionIndex: z.number().int().min(0).max(99).optional(),
    optionIndexes: z.array(z.number().int().min(0).max(99)).min(1).max(8).optional(),`;
const tail = `    answers: z.array(z.object({
      picks: z.array(z.number().int().min(0).max(99)).max(9),
      other: z.string().max(2000).optional(),
    }).strict()).min(1).max(8).optional(),
  })
  .strict()
  .refine((body) => body.choice !== 'answers' || body.answers !== undefined, { message: 'answers is required' })
  .refine((body) => body.choice !== 'option' || body.optionIndex !== undefined, { message: 'optionIndex is required' })
  .refine((body) => body.choice !== 'options' || body.optionIndexes !== undefined, { message: 'optionIndexes is required' });`;
for (const p of [part, tail]) if (!source.includes(p)) { console.log(`the source no longer holds: ${p.slice(0, 80)}`); process.exit(1); }
const AnswerSchema = z
  .object({
    choice: z.enum(['allow_once', 'allow_always', 'deny', 'option', 'options', 'answers']),
    optionIndex: z.number().int().min(0).max(99).optional(),
    optionIndexes: z.array(z.number().int().min(0).max(99)).min(1).max(8).optional(),
    answers: z.array(z.object({
      picks: z.array(z.number().int().min(0).max(99)).max(9),
      other: z.string().max(2000).optional(),
    }).strict()).min(1).max(8).optional(),
  })
  .strict()
  .refine((body) => body.choice !== 'answers' || body.answers !== undefined, { message: 'answers is required' })
  .refine((body) => body.choice !== 'option' || body.optionIndex !== undefined, { message: 'optionIndex is required' })
  .refine((body) => body.choice !== 'options' || body.optionIndexes !== undefined, { message: 'optionIndexes is required' });

let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const PIECES = ['a', 'Yes', ' ', '  ', '\t', '\n', '\r\n', '\x1b', '\x00', '\x7f', '\x85', '\x9f', ' ', ' ', '﻿', '😀', 'é', 'x'.repeat(260)];
const textOf = (n = rnd(5)): string => Array.from({ length: n }, () => pick(PIECES)).join('');
const opts = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `o${i}` }));
function request(): Record<string, unknown> {
  const r: Record<string, unknown> = { id: 'r1', cli: pick(['claude', 'claude', 'codex', 'gemini']), kind: pick(['permission', 'question', 'question', 'plan']) };
  if (rnd(8) === 0) r.source = pick(['timer', 'notification', 'hook']);
  if (rnd(10) === 0) r.ambiguous = pick([true, false, 1, 0, '']);
  if (rnd(3) === 0) r.tool = pick(['Bash', 'apply_patch', 'Read', 'Edit']);
  if (rnd(3) === 0) r.canAlwaysAllow = pick([true, false, 'true']);
  if (r.kind === 'question') {
    if (rnd(2)) r.options = opts(pick([0, 1, 2, 3, 8, 9]));
    if (rnd(2)) r.questions = Array.from({ length: pick([1, 2, 3]) }, () => ({ question: 'q', options: opts(pick([1, 2, 3, 8, 9])), multiSelect: pick([true, false, false, undefined]) }));
  }
  return r;
}
const idx = () => pick([0, 0, 1, 2, 3, 8, 9, 10, 99, 100, -1, 1.5]);
function answerItem(): unknown {
  if (rnd(30) === 0) return pick([null, 1, { picks: [0], extra: 1 }, { other: 'x' }]);
  const a: Record<string, unknown> = { picks: Array.from({ length: pick([0, 1, 1, 2, 3, 10]) }, idx) };
  if (rnd(3) === 0) a.other = rnd(20) ? textOf() : pick(['x'.repeat(2001), 1]);
  return a;
}
function body(): unknown {
  if (rnd(25) === 0) return pick([null, [], 'x', 1]);
  const b: Record<string, unknown> = {};
  if (rnd(20)) b.choice = pick(['allow_once', 'allow_always', 'deny', 'option', 'options', 'answers', 'answers', 'maybe']);
  if (rnd(3) === 0) b.optionIndex = idx();
  if (b.choice === 'options' ? rnd(4) : rnd(3) === 0) b.optionIndexes = Array.from({ length: pick([0, 1, 2, 3, 9]) }, () => (rnd(2) ? rnd(2) : idx()));
  if (b.choice === 'answers' ? rnd(8) : rnd(4) === 0) b.answers = Array.from({ length: pick([0, 1, 1, 2, 3, 9]) }, answerItem);
  if (rnd(30) === 0) b.extra = 1;
  return b;
}
function node(c: unknown[]): unknown {
  switch (c[0]) {
    case 'body': return AnswerSchema.safeParse(c[1]).success;
    case 'clean': return CL.cleanTypedAnswer(c[1] as string);
    case 'keys': {
      const parsed = AnswerSchema.safeParse(c[2]);
      if (!parsed.success) return 'invalid';
      return K.answerKeysFor(c[1], parsed.data, c[3] ? { AASC_CODEX_ANSWER_KEYS: '0' } : {});
    }
  }
  return null;
}
function input(): unknown[] {
  switch (rnd(6)) {
    case 0: return ['body', body()];
    case 1: return ['clean', textOf(rnd(8))];
    default: return ['keys', request(), body(), rnd(6) === 0];
  }
}

const lines: string[] = [];
const want: string[] = [];
const seen = new Set<string>();
for (let i = 0; i < Number(cases); i++) {
  const c = input();
  lines.push(JSON.stringify(c));
  const w = node(c);
  want.push(JSON.stringify(w) ?? 'null');
  const shape = Array.isArray(w) ? `steps:${(c[2] as any)?.choice}` : typeof w === 'string' ? (w === 'invalid' ? 'invalid' : 'one') : String(w);
  seen.add(`${c[0]}:${c[0] === 'keys' ? shape : String(w).slice(0, 1)}`);
}
const run = spawnSync(bin, { input: lines.join('\n') + '\n', maxBuffer: 1 << 30 });
const got = run.stdout.toString().trimEnd().split('\n');
let bad = 0;
for (let i = 0; i < want.length; i++) {
  if (got[i] !== want[i]) {
    if (bad++ < 6) console.log(`DIFFER ${lines[i].slice(0, 400)}\n node ${want[i].slice(0, 300)}\n rust ${got[i]?.slice(0, 300)}`);
  }
}
const missing = ['body:t', 'body:f', 'keys:invalid', 'keys:null', 'keys:one', 'keys:steps:answers', 'keys:steps:options'].filter((k) => !seen.has(k));
if (missing.length) { console.log(`never reached: ${missing.join(', ')}`); bad++; }
console.log(bad ? `${bad} of ${want.length} DIFFER` : `${want.length} match (${seen.size} outcomes reached)`);
process.exit(bad ? 1 : 0);
