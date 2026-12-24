// Random popups: Node's prompt, label, last answer, CLI choice and launch line against server/src/floating.rs.
// The launch decision is spawnFloatingSession's own steps over its own helpers: it cannot run without a terminal.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { buildForkCommand, buildLaunchCommand, resolveOriginCli } from '../../server/floatingSessionSpawner.js';
import { buildPrompt, customFloatLabel, floatLabel } from '../../server/floatingPrompt.js';
import { readClaudeLastAssistant, readCodexLastAssistant, resolveResumableClaudeSessionId } from '../../server/extractPreviousAnswer.js';
import { applyClaudeLaunchFlags, reconstructPermissionFlags, sanitizeModelId } from '../../server/config.js';
import { resumableIdOf } from '../../server/sessionStore.js';

const [bin, cases = '20000', seed = '1'] = process.argv.slice(2);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(list: readonly T[]): T => list[rnd(list.length)];
const some = <T,>(p: number, f: () => T): T | undefined => (rnd(100) < p ? f() : undefined);
const home = process.env.HOME as string;
const ID = ['11111111-2222-4333-8444-555555555555', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', 'term-1-abc', "it's", '../-work-b-c/x', ''];
const text = (): string => Array.from({ length: rnd(9) }, () => pick(['a', 'word ', ' ', '\n', '\t', "'", '"', '$(x)', '{n}', '{l}', '标题', '😀', ' ', '﻿', '\u0085', '`', '\\', '--model x', ' --effort high', '-n z', 'x'.repeat(23), '—', ' ', '--permission-mode plan', '--dangerously-skip-permissions', '[1m', '\u001b[1m'])).join('');
// Transcripts: every record shape the reader meets, whole files and broken ones.
const block = (): unknown => pick<() => unknown>([() => ({ type: 'text', text: text() }), () => ({ type: 'tool_use', name: 'x' }), () => ({ text: text() }), () => ({ text: `${text()}<oai-mem-citation>${text()}</oai-mem-citation>` }), () => ({ type: 'text' }), () => ({ type: 'text', text: 5 }), () => 5, () => 'str', () => null, () => []])();
const content = (): unknown => pick<() => unknown>([text, text, () => Array.from({ length: rnd(4) }, block), () => undefined, () => null, () => 7, () => ({})])();
const record = (): string => pick<() => string>([
  () => JSON.stringify({ type: pick(['assistant', 'assistant', 'user', 'system']), message: pick<() => unknown>([() => ({ role: pick(['assistant', 'user', undefined]), content: content() }), () => null, () => 'm', () => undefined])(), content: some(20, content) }),
  () => JSON.stringify({ role: 'assistant', content: content() }), () => JSON.stringify({ message: { role: 'assistant', content: content() } }),
  () => JSON.stringify({ type: pick(['response_item', 'response_item', 'x']), payload: { type: pick(['message', 'message', 'reasoning']), role: pick(['assistant', 'assistant', 'user']), content: pick<() => unknown>([() => Array.from({ length: rnd(4) }, block), () => 'x', () => undefined])() } }),
  () => JSON.stringify({ type: pick(['event_msg', 'event_msg', 'x']), payload: { type: pick(['agent_message', 'agent_message', 'x']), message: pick<() => unknown>([text, text, () => `${text()}<oai-mem-citation>x</oai-mem-citation>${text()}`, () => 5, () => '<oai-mem-citation>x</oai-mem-citation>'])() } }), () => JSON.stringify({ payload: pick([null, 5, 'x', []]) }),
  () => '', () => '  ', () => '{bad', () => '[]', () => '5', () => '"s"', () => '  ' + JSON.stringify({ type: 'assistant', message: { content: 'padded' } }), () => (rnd(8) ? '{}' : 'null'),
])();
const dirs = ['-work-a', 'work-b.c', '-work-b-c'];
for (const d of dirs) mkdirSync(`${home}/.claude/projects/${d}`, { recursive: true });
mkdirSync(`${home}/t/dir.jsonl`, { recursive: true });
const files = Array.from({ length: 300 }, (_, i) => { const f = `${home}/t/${i % 7 ? `conv-${i}` : `term-${i}`}.jsonl`; writeFileSync(f, Array.from({ length: rnd(7) }, record).join(pick(['\n', '\n', '\r\n']))); return f; });
files.push(`${home}/t/dir.jsonl`, `${home}/t/none.jsonl`);
for (const d of dirs) if (d !== 'work-b.c') writeFileSync(`${home}/.claude/projects/${d}/${ID[0]}.jsonl`, JSON.stringify({ type: 'assistant', message: { content: `own ${d}` } }));
writeFileSync(`${home}/.claude/projects/work-b.c/${ID[1]}.jsonl`, '');
// Files an unsafe id would reach.
for (const f of ["-work-a/it's", '-work-b-c/x']) writeFileSync(`${home}/.claude/projects/${f}.jsonl`, JSON.stringify({ type: 'assistant', message: { content: 'not this one' } }));

const MODES = ['explain-learning', 'explain-native', 'vocab-native', 'translate-selection-learning', 'translate-selection-native', 'translate-answer', 'translate-file', 'custom'] as const;
const Schema = z.object({
  originSessionId: z.string().min(1).max(200), spawnTerminalId: z.string().max(200).optional(), mode: z.enum(MODES),
  selection: z.string().max(64 * 1024).optional(), contextLine: z.string().max(2 * 1024).optional(), fileContent: z.string().max(256 * 1024).optional(), filePath: z.string().max(2048).optional(),
  customPrompt: z.string().max(64 * 1024).optional(), nativeLanguage: z.string().min(1).max(64), learningLanguage: z.string().min(1).max(64), inheritContext: z.boolean().optional(),
  model: z.string().max(200).optional(), effortLevel: z.string().max(32).optional(),
});
const card = (): Record<string, unknown> => ({
  sessionId: pick(ID), launchResumeId: some(30, () => pick(ID)), cliSource: some(50, () => pick(['claude', 'Claude', 'codex', 'opencode', ''])),
  startupCommand: some(40, () => pick(['claude', '/a/claude --x', 'codex', ' CODEX y', 'claudex', 'zsh', 'env claude', 'x/codex'])), sshCommand: some(30, () => pick(['claude', 'codex', 'bash'])), sshConfig: some(30, () => ({ host: pick(['localhost', 'box', '']), username: some(50, () => 'me'), command: pick(['claude', 'codex', '']) })),
  model: some(50, () => pick(['opus', 'gpt-5', 'claude-opus-4-8[1m]', 'o3', 'haiku-o1', 'claude-o1-x', 'zzz', '', '\u001b[1mfable', 'bad model'])), effortLevel: some(50, () => pick(['low', 'ultracode', 'max', 'minimal', '', 'zz'])),
  permissionMode: some(50, () => pick(['plan', 'bypassPermissions', 'default', 'YOLO', '', 'auto edit'])), projectPath: some(85, () => pick(['/work/a', 'work/b.c', '/work/b.c', '/none', ''])), transcriptPath: some(70, () => pick(files)),
  promptHistory: pick([[], [{ text: 'x', timestamp: 1 }], undefined]),
});
const body = (): Record<string, unknown> => ({
  originSessionId: pick(['o', 'o', 'o', 'x'.repeat(200)]), spawnTerminalId: some(20, () => 'term-9'), mode: pick(MODES), selection: some(85, text), contextLine: some(50, text), fileContent: some(60, text), filePath: some(40, text), customPrompt: some(85, text),
  nativeLanguage: pick(['中文', 'English', 'x {l} y', ' ']), learningLanguage: pick(['English', 'Français', '{n}']), inheritContext: some(40, () => rnd(2) === 0), model: some(30, () => pick(['sonnet', '', 'bad model', 'claude-opus-4-8[1m]'])), effortLevel: some(30, () => pick(['high', '', 'ultracode', 'zz'])),
  ...some(8, () => pick<() => object>([() => ({ mode: pick(['other', '', 5, null]) }), () => ({ originSessionId: pick(['', 'x'.repeat(201), 1]) }), () => ({ nativeLanguage: pick(['', 'x'.repeat(65), null]) }), () => ({ inheritContext: pick([null, 'true', 1]) }), () => ({ model: 'x'.repeat(pick([200, 201])) }), () => ({ contextLine: '😀'.repeat(pick([1024, 1025])) }), () => ({ selection: null }), () => ({ extra: 1 })])()),
});
const inputs = Array.from({ length: Number(cases) }, () => JSON.parse(JSON.stringify({ body: body(), card: card(), parent: some(20, card) })));
const expected = ({ body: b, card: c, parent: p }: { body: any; card: any; parent?: any }): unknown[] => {
  const parsed = Schema.safeParse(b);
  if (!parsed.success) return [null];
  const a = parsed.data;
  const answer = resolveOriginCli(c) === 'codex' ? (c.transcriptPath ? readCodexLastAssistant(c.transcriptPath) : null) : readClaudeLastAssistant(c.sessionId || null, c.projectPath || '', c.transcriptPath || null);
  const prompt = buildPrompt(a, answer);
  const label = a.mode === 'custom' ? customFloatLabel(a.customPrompt || '') : floatLabel(a.mode, a.nativeLanguage, a.learningLanguage);
  const out: unknown[] = [resolveOriginCli(c) === 'claude', answer, prompt, label];
  if (!prompt) return [...out, null, null, null];
  const model = a.model || c.model, effort = a.effortLevel || c.effortLevel, parent = p ?? c;
  const id = resumableIdOf(parent);
  const internal = id.startsWith('term-') || !/^[a-zA-Z0-9_\-]+$/.test(id);
  const far = parent.sshConfig?.username && parent.sshConfig.host && parent.sshConfig.host !== 'localhost';
  const cli = resolveOriginCli(c);
  const resumeId = cli === 'codex' || internal || far ? id : resolveResumableClaudeSessionId(id, parent.projectPath || '', parent.transcriptPath || null);
  const inherit = a.inheritContext !== false && (parent.promptHistory?.length ?? 0) > 0 && !!resumeId;
  // Node edits the line with the prompt already in it, so a prompt with flags in it loses them, or its quotes: here the
  // flags are put on around a stand-in, and the prompt is put in last, without what a line editor acts on.
  const STAND = 'aasc-prompt';
  const line = inherit ? buildForkCommand(cli as 'claude', resumeId || id, STAND) : buildLaunchCommand(cli, STAND);
  const flagged = applyClaudeLaunchFlags(cli === 'claude' ? reconstructPermissionFlags(line, c.permissionMode) : line, model, effort);
  if (flagged.split(`'${STAND}'`).length !== 2) throw new Error(flagged);
  const typed = Array.from(prompt.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')).filter((ch) => ch === '\n' || !/[\x00-\x1f\x7f-\x9f]/.test(ch)).join('');
  return [...out, flagged.replace(`'${STAND}'`, () => `'${typed.replace(/'/g, `'"'"'`)}'`), sanitizeModelId(model) || null, effort ?? null];
};
const run = spawnSync(bin, { input: inputs.map((i) => JSON.stringify(i)).join('\n'), maxBuffer: 1 << 30, encoding: 'utf8', env: process.env });
if (run.status !== 0) console.log(run.stderr.slice(0, 600));
const lines = run.stdout.split('\n').filter(Boolean);
let same = 0, shown = 0, refused = 0, answered = 0, inherited = 0, built = 0, codexes = 0;
inputs.forEach((input, i) => {
  // Through JSON once: a lone surrogate reaches the shell (and the reader's file) as U+FFFD either way.
  const want = JSON.stringify(expected(input));
  const w = JSON.parse(want);
  if (w[0] === null) refused++; if (w[1]) answered++; if (w[4]) built++; if (/--fork-session '|^codex.* fork /.test(String(w[4]))) inherited++; if (String(w[4]).startsWith('codex')) codexes++;
  if (want === lines[i]) same++;
  else if (shown++ < 4) console.log(`${JSON.stringify(input).slice(0, 1500)}\n node ${want}\n rust ${lines[i]}`);
});
console.log(`${same}/${inputs.length} cases match (${refused} refused, ${answered} with an answer, ${built} lines, ${inherited} forked, ${codexes} Codex)`);
process.exit(same === inputs.length ? 0 : 1);
