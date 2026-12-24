// Random model lists: Node's normalizeClaudeModelList / normalizeCodexModelList (server/*ModelCatalog.ts) against
// server/src/model_catalog.rs, and Node's real queryClaudeCli fed one line by a fake probe (no process is started).
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const [bin, cases, seed, root] = process.argv.slice(2);
const C = await import(`${root}/server/claudeModelCatalog.ts`);
const X = await import(`${root}/server/codexModelCatalog.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const SPACE = ['', ' ', '\t', '\n', ' ', '﻿', ' ', '　', '᠎', '​', ' '];
const ids = ['opus', 'sonnet', 'fable', 'default', 'claude-opus-5-5', 'gpt-6', 'gpt-6.1-codex', 'a_b', 'x[1m]', 'bad id', 'é', '', 'Default', 'a'.repeat(128), 'a'.repeat(129), 'o/p'];
const word = (): unknown => rnd(12) ? `${pick(SPACE)}${pick(ids)}${pick(SPACE)}` : pick([null, 5, true, ['opus'], { v: 1 }]);
const maybe = (o: Record<string, unknown>, k: string, v: unknown) => { if (v !== undefined) o[k] = v; };
const claudeRow = (): unknown => {
  if (!rnd(20)) return pick([null, 'opus', 3, []]);
  const o: Record<string, unknown> = {};
  maybe(o, 'value', pick([word(), word(), undefined]));
  maybe(o, 'resolvedModel', pick([word(), undefined, 'claude-opus-5-5']));
  maybe(o, 'displayName', pick([undefined, '', ' Opus 5.5 ', '﻿', 7, 'Fable']));
  maybe(o, 'description', pick([undefined, ' best ', '', null, ' x ']));
  return o;
};
const codexRow = (): unknown => {
  if (!rnd(20)) return pick([null, 'gpt', 3, []]);
  const o: Record<string, unknown> = {};
  maybe(o, 'id', pick([word(), word(), undefined]));
  maybe(o, 'hidden', pick([undefined, true, false, 'true', 1]));
  maybe(o, 'isDefault', pick([undefined, true, false, 'true', 1]));
  maybe(o, 'displayName', pick([undefined, '', ' GPT-6 ', '　', 7]));
  maybe(o, 'description', pick([undefined, ' fast ', '', null]));
  return o;
};
const rows = (f: () => unknown) => Array.from({ length: rnd(8) }, f);
const wrap = (field: string, l: unknown[]): unknown => rnd(15) ? { [field]: l } : pick([null, l, { [field]: 'x' }, 5, {}]);
const answer = (): unknown => wrap('models', rows(claudeRow));
const line = (): string => {
  const r: Record<string, unknown> = {};
  maybe(r, 'request_id', pick(['aasc-models-1', 'aasc-models-1', 'other', undefined, 1]));
  maybe(r, 'subtype', pick(['success', 'success', 'error', undefined]));
  maybe(r, 'error', pick([undefined, 'boom', ' ', 3]));
  maybe(r, 'response', pick([answer(), answer(), undefined]));
  const m: Record<string, unknown> = {};
  maybe(m, 'type', pick(['control_response', 'control_response', 'system', undefined]));
  maybe(m, 'response', rnd(10) ? r : pick([null, [r], 'x']));
  return rnd(15) ? JSON.stringify(m) : pick(['Last login: today', '', '{', 'null', '[]']);
};
const inputs = Array.from({ length: Number(cases) }, () => {
  const k = pick(['claude', 'codex', 'line']);
  return [k, k === 'claude' ? answer() : k === 'codex' ? wrap('data', rows(codexRow)) : line()] as [string, unknown];
});
const run = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
if (run.status !== 0) console.log(run.stderr.slice(0, 600));
const got = run.stdout.split('\n');
// A fake probe: answers with the case's line, then ends (as a CLI that said nothing more would).
const fake = (text: string) => () => {
  const child = new EventEmitter() as any;
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
  child.kill = () => true;
  setImmediate(() => { child.stdout.end(`${text}\n`); setTimeout(() => child.emit('exit', 0, null), 5); });
  return child;
};
let bad = 0, rowsSeen = 0, oks = 0;
for (const [i, [k, a]] of inputs.entries()) {
  let want: unknown;
  if (k === 'claude') want = C.normalizeClaudeModelList(a);
  else if (k === 'codex') want = X.normalizeCodexModelList(a);
  else want = await C.queryClaudeCli(fake(a as string), 2000).then((m: unknown) => { oks++; return { ok: m }; }, () => ({ err: true }));
  if (Array.isArray(want)) rowsSeen += want.length;
  const w = JSON.stringify(want);
  if (w !== got[i] && bad++ < 4) console.log(`DIFFER ${k} ${JSON.stringify(a).slice(0, 400)}\n node ${w.slice(0, 400)}\n rust ${got[i]?.slice(0, 400)}`);
}
console.log(bad ? `${bad} of ${inputs.length} DIFFER` : `${inputs.length} match (${rowsSeen} rows, ${oks} probe answers)`);
process.exit(bad ? 1 : 0);
