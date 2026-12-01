// Random transcripts, snapshots and runtimes: Node's sessionRuntime.ts, modelLabel.ts, stopHooksState.ts and
// proceed check against the crate (examples/runtime_replay). Every field and its order is compared.
import { spawnSync } from 'node:child_process';
import { launchFlagsFromRuntime, mergeRuntime, readingFromStatusLine, readingFromTranscript, runtimeVisiblyChanged } from '../../server/sessionRuntime.js';
import { stopHooksSettled } from '../../server/stopHooksState.js';
import { lastAnswerAsksForProceed } from '../../server/proceedRequest.js';
import { formatModelLabel, modelFlagFromLabel } from '../../src/lib/modelLabel.js';
const [bin, cases = '20000', seed = '1'] = process.argv.slice(2);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(list: readonly T[]): T => list[rnd(list.length)];
const some = <T,>(p: number, f: () => T): T | undefined => (rnd(100) < p ? f() : undefined);
const MODELS = ['claude-opus-5-5', 'Opus 5.5', 'opus', 'claude-sonnet-5-5', 'Sonnet 5.5', 'Sonnet 4', 'Sonnet 3.7', 'sonnet[1m]', 'Opus 5.5[1M]', 'claude-opus-5-5-20260101', 'claude-3-7-sonnet-20250219', 'claude-3-opus', 'opusplan', 'gpt-5.5', 'GPT-5.5 Codex', '<synthetic>', '', '  ', ' Opus 5.5 ', 'Opus 5.5 (1M context)', 'haiku', 'Haiku 04.5', 'claude-haiku-4', 'x'.repeat(79), 'y'.repeat(81), `${'z'.repeat(79)}é😀`, `${'m'.repeat(201)}`, 'm'.repeat(200), 'n'.repeat(128), 'n'.repeat(129), 'ÉCLAIR', '模型 5.5', 'a`b', 'claude-opus-10-12', 'Opus 10.12', 'x[1m]', '[1m]', 'é[1m]', ' opus '];
const model = (): string => pick(MODELS);
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'minimal', 'ultracode', 'auto', 'x', 'a'.repeat(16), 'a'.repeat(17), 'High', 'low2', 'low_', 'low-ish', '', 'lowé', 'ma x'];
const T0 = 1_790_000_000_000;
const when = (): number => T0 + rnd(12) * 1000;
const stamp = (): unknown => (rnd(20) ? new Date(when()).toISOString() : pick([undefined, 5, 'nope', '', null, '2026-12-01']));
const out = (): string => pick<() => string>([
  () => `Set model to \`${model()}\` and saved`, () => `Set model to \`${model()}\``, () => `Set model to \`\` and Set model to \`${model()}\``, () => `Set model to ${model()}`,
  () => `Kept model as ${model()}`, () => 'Kept the model', () => "Couldn't switch model now", () => 'Model switch cancelled', () => ` Kept model as x`, () => 'not Kept the model',
  () => `Set effort level to ${pick(EFFORTS)}: saved`, () => `Set effort level to ${pick(EFFORTS)}`, () => `x Set effort level to ${pick(EFFORTS)}(x)`, () => `Kept effort level as ${pick(EFFORTS)}`, () => 'Not applied: CLAUDE_CODE_EFFORT_LEVEL is set', () => "Couldn't set effort level", () => '', () => 'hi',
])();
const wrap = (t: string): string => pick([t, `<local-command-stdout>${t}</local-command-stdout>`, `<local-command-stdout>\n${t}\n</local-command-stdout>`, `a<local-command-stdout></local-command-stdout><local-command-stdout>${t}</local-command-stdout>`, `<local-command-stdout>${t}`]);
const name = (): string => `${pick(['', 'x '])}<command-name>${pick(['/model', 'model', '/effort', '/clear', '//model'])}</command-name>${pick(['', '\n'])}${pick(['', `<command-args>${pick(['', ' ', model(), 'opusplan', 'a\nb', 'high'])}</command-args>`])}`;
const count = (): unknown => pick<() => unknown>([() => rnd(300000), () => rnd(1000) / 7, () => 0, () => 0.5, () => 1.5, () => 0.49999999999999994, () => -1, () => '5', () => null, () => undefined, () => 1e300, () => 200000, () => 1000000])();
const info = (): unknown => pick<() => unknown>([() => ({ model_context_window: pick([258400, 0, count()]), last_token_usage: pick<() => unknown>([() => ({ total_tokens: count(), reasoning_output_tokens: count(), input_tokens: count(), cached_input_tokens: count(), cache_write_input_tokens: count(), output_tokens: count() }), () => null, () => 'x', () => ({ total_tokens: 129200 })])() }), () => null, () => [], () => 'x', () => undefined])();
const line = (): string => {
  const ts = stamp(), side = some(10, () => pick([true, false, 1]));
  const text = pick(['Say "proceed" and I start.', 'Done.', 'Reply **proceed** to continue', 'Shall I go ahead? Say "go".', '']);
  const o = pick<() => unknown>([
    () => ({ type: 'system', subtype: pick(['local_command', 'local_command', 'stop_hook_summary', 'other']), content: pick<() => unknown>([() => wrap(out()), () => wrap(out()), () => 5])(), commandRun: pick<() => unknown>([() => ({ command: pick(['model', 'effort', 'clear', 5]), args: pick([undefined, '', model(), ' ', 5]) }), () => null, () => undefined, () => 'model'])() }),
    () => ({ type: 'user', message: { content: pick<() => unknown>([name, () => wrap(out()), () => name() + wrap(out()), () => 'hello', () => pick(['<system-reminder x', ' <bash-stderr>', '<local-command-caveat>', '<task-notification', '<bash-in', '', ' ']), () => [{ type: 'text', text: 'x' }], () => [null, 'x', { type: 'image' }], () => [{ type: 'text', text: '<command-message a' }, { text: 5 }], () => [{ type: 'tool_result', content: 'x' }]])() } }),
    () => ({ type: 'user', message: { content: pick<() => unknown>([name, () => wrap(out())])() } }),
    () => ({ type: 'event_msg', payload: pick<() => unknown>([() => ({ type: pick(['token_count', 'token_count', 'task_started']), info: info() }), () => null, () => 'x'])() }),
    () => ({ type: 'turn_context', payload: pick<() => unknown>([() => ({ model: pick<unknown>([model(), 5, undefined]), effort: pick<unknown>([pick(EFFORTS), 5, undefined, null]) }), () => null, () => undefined])() }),
    () => ({ type: 'assistant', message: pick<() => unknown>([() => ({ model: pick<unknown>([model(), model(), 5, undefined]), content: [{ type: 'text', text }] }), () => ({ model: model(), content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] }), () => null])() }),
    () => ({ type: 'event_msg', payload: { type: 'token_count', info: { model_context_window: 258400, last_token_usage: { total_tokens: rnd(300000), reasoning_output_tokens: count(), input_tokens: count(), cached_input_tokens: count(), cache_write_input_tokens: count(), output_tokens: count() } } } }),
    () => ({ type: 'system', subtype: 'local_command', content: wrap(out()), commandRun: { command: pick(['model', 'effort']), args: pick(['', model(), 'opusplan']) } }),
    () => ({ type: 'assistant', message: { model: model(), content: pick<unknown>([text, [{ type: 'text', text }, { type: 'text', text: 'b' }], [{ type: 'text', text: 'Reply' }, { type: 'text', text: 'proceed' }], [{ type: 'text', text: 'Re' }, { type: 'text', text: 'ply proceed' }], [{ type: 'text', text: 'Done, rep' }, { type: 'text', text: 'ly **proceed**' }], [{ type: 'thinking' }], []]) } }),
    () => ({ type: 'system', subtype: 'stop_hook_summary' }),
    () => ({ type: 'attachment', attachment: pick<() => unknown>([() => ({ type: pick(['hook_blocking_error', 'hook_success']), hookEvent: pick(['Stop', 'PreToolUse']) }), () => null, () => 'hook_blocking_error'])() }),
    () => ({ type: 'queue-operation', content: 'stop_hook_summary "assistant" hook_blocking_error' }),
  ])() as object;
  const json = JSON.stringify({ ...o, ...(side === undefined ? {} : { isSidechain: side }), ...(rnd(12) ? {} : { isMeta: pick([true, 1]) }), timestamp: ts });
  return pick([...Array(24).fill(json), `${json} `, `\ufeff${json}`, ` ${json}`, json.slice(0, -2), '', '[1]', 'null', `"assistant" stop_hook_summary`]);
};
const snapshot = (): unknown => pick<() => unknown>([
  () => ({ ts: pick([when(), when(), when(), 0, -1, '5', undefined, 1.5]), model: pick<() => unknown>([() => ({ id: pick<unknown>([model(), undefined, 5]), display_name: pick<unknown>([model(), undefined, '  ', 5]) }), () => null, () => 'x'])(), effort: pick<() => unknown>([() => ({ level: pick<unknown>([pick(EFFORTS), 5, undefined]) }), () => null, () => 'high', () => undefined])(),
    ...(rnd(2) ? { context: pick<() => unknown>([() => ({ used_percentage: count(), size: count(), tokens: count(), parts: pick<() => unknown>([() => ({ input: count(), cacheWrite: count(), cacheRead: count(), output: count() }), () => null, () => [], () => 'x'])() }), () => null, () => [], () => 'x'])() } : {}) }),
  () => null, () => [], () => 'x', () => 5,
])();
const inputs: string[] = [], want: string[] = [];
const seen = { settled: 0, proceed: 0, merged: 0, same: 0, visible: 0, ultracode: 0, context: 0, kept: 0, launch: 0 };
for (let i = 0; i < Number(cases); i++) {
  const lines = Array.from({ length: rnd(14) }, line);
  const snaps = Array.from({ length: 1 + rnd(2) }, snapshot);
  const steps = Array.from({ length: 1 + rnd(4) }, () => pick(['t', 's', 's2', 't2']));
  const lines2 = Array.from({ length: rnd(8) }, line);
  const label = model();
  const flags = { model: pick([undefined, null, 'opus', '']), effortLevel: pick([undefined, null, 'ultracode', 'high', '']) };
  const input = JSON.stringify({ lines, lines2, snaps, steps, label, ...flags });
  const back = JSON.parse(input);
  const readings: Record<string, any> = { t: readingFromTranscript(back.lines), t2: readingFromTranscript(back.lines2), s: readingFromStatusLine(back.snaps[0]), s2: readingFromStatusLine(back.snaps[1]) };
  let runtime: any; const log: unknown[] = [];
  for (const s of steps) {
    const r = readings[s]; if (!r) { log.push('none'); continue; }
    const next = mergeRuntime(runtime, r);
    const visible = next ? runtimeVisiblyChanged(runtime, next) : null;
    if (next) runtime = next;
    const f = launchFlagsFromRuntime(runtime, { model: back.model, effortLevel: back.effortLevel });
    log.push([next, visible, f.model ?? null, f.effortLevel ?? null]);
    if (next) seen.merged++; else seen.same++; if (visible) seen.visible++; if (f.effortLevel === 'ultracode' && runtime?.effort === 'xhigh') seen.ultracode++;
  }
  if (readings.t.context) seen.context++; if (readings.t.modelKeptAt || readings.t.effortKeptAt) seen.kept++; if (readings.t.launchModel) seen.launch++;
  const settled = stopHooksSettled(back.lines), owed = lastAnswerAsksForProceed(back.lines);
  if (settled) seen.settled++; if (owed) seen.proceed++;
  inputs.push(input);
  want.push(JSON.stringify([readings.t, readings.s ?? null, log, settled, owed, formatModelLabel(label), modelFlagFromLabel(label) ?? null]));
}
const run = spawnSync(bin, { input: inputs.join('\n'), maxBuffer: 1 << 30, encoding: 'utf8' });
const got = run.stdout.split('\n').filter(Boolean);
let same = 0, shown = 0;
want.forEach((w, i) => { if (w === got[i]) same++; else if (shown++ < 3) process.stdout.write(`case ${inputs[i].slice(0, 2500)}\n node ${w}\n rust ${got[i]}\n`); });
for (const [k, n] of Object.entries(seen)) if (!n) process.stdout.write(`NEVER REACHED: ${k}\n`);
process.stdout.write(`${same}/${want.length} cases match (${Object.entries(seen).map(([k, n]) => `${k} ${n}`).join(', ')})\n`);
process.exit(same === want.length ? 0 : 1);
