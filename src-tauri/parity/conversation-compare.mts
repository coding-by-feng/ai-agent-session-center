// A session's conversation read from its transcript: random transcripts and diffs through the TypeScript (and
// npm's `diff`) and the Rust port, each in the same folders. Args: replay binary, cases, seed, repo, folder.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const [bin, count, seed0, repo, dir] = process.argv.slice(2), N = Number(count), S = join(repo, 'server');
delete process.env.CODEX_HOME;
const { readClaudeChatPage } = await import(join(S, 'chat/claudeTranscript.ts'));
const { readCodexChatPage } = await import(join(S, 'chat/codexTranscript.ts'));
const { locateTranscript, transcriptCliOf, resetTranscriptLocatorCache } = await import(join(S, 'chat/transcriptLocator.ts'));
const { buildSessionChanges } = await import(join(S, 'chat/sessionChanges.ts'));
const { readContextBreakdown, resetContextBreakdownCache } = await import(join(S, 'chat/contextBreakdown.ts'));
const { readSessionUsage, resetSessionUsageCache } = await import(join(S, 'chat/sessionUsage.ts'));
const { markTranscriptSecrets } = await import(join(S, 'chat/transcriptMarks.ts'));
const { readClaudeTranscript } = await import(join(S, 'extractPreviousAnswer.ts'));
const { findSubagentTranscript, readSubagentTranscriptPage, SUBAGENT_ID_RE } = await import(join(S, 'subagentTranscript.ts'));
const { secretTouch, pathLooksSecretIn } = await import(join(S, 'chat/secretCalls.ts'));
const { CursorError } = await import(join(S, 'chat/transcriptPager.ts'));
const diffs = await import(join(S, 'chat/diffHunks.ts'));
const log = (await import(join(S, 'logger.ts'))).default as any;
for (const k of ['info', 'warn', 'error', 'debug']) log[k] = () => {};
let seed = Number(seed0);
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), seed | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
const int = (n: number) => Math.floor(rnd() * n), pick = <T,>(a: readonly T[]): T => a[int(a.length)], chance = (p: number) => rnd() < p;
const list = <T,>(n: number, f: (i: number) => T): T[] => Array.from({ length: int(n + 1) }, (_, i) => f(i));
const many = (n: number, f: () => string) => list(n, f).join('');
const WORD = ['a', 'b', 'the ', 'x y', '\n', '\r\n', ' ', '\t', ' ', '﻿', '　', 'é', '中', '😀', '\ud83d', '\udc00', '"', '\\', '/', '<', '>', '`', "'", '.env', '/etc/x', '~/.ssh/id_rsa', 'src/a.ts', '\0', ' '];
const TEXT = ['<command-name>/x</command-name>', '<command-name> </command-name>', '<command-args>do it</command-args>', '<command-args> </command-args>', '<local-command-stdout>out\n</local-command-stdout>', '<local-command-stdout></local-command-stdout>', '<local-command-stderr>err</local-command-stderr>', '<local-command-caveat>', '[Request interrupted by user', ' [Request interrupted by user for tool use]', '<task-notification>', '<status>done</status>', '<status> </status>', '<system-reminder>', 'Base directory for this skill: /a/b/c/', 'Base directory for this skill:\n\\x\\y', '# AGENTS.md instructions', '#AGENTS.md2', '<environment_context>', '<a-b x>', '<image name=x>', '</image>', '<image', 'Script failed', ' Script failed now', 'Script failedx', '[external_agent_tool_call: Bash]', '<oai-mem-citation>x</oai-mem-citation>', '<oai-mem-citation', '"tool_use"', '"compact_boundary"', '"usage"', '"assistant"', '"FileChange"', 'apply_patch', '"tool_use_id": "t1"', '"name":"Edit"'];
const prose = (n = 6): string => (chance(0.3) ? pick(TEXT) : '') + many(n, () => (chance(0.25) ? pick(TEXT) : pick(WORD))) + (chance(0.02) ? pick(['x', '中', '😀', ' y']).repeat(pick([10, 100, 4090, 8200, 17000, 70000])) : '');
const odd = (): unknown => pick([null, true, false, 0, 1, -1, 3.5, 1e21, '', 'x', [], {}, [1], { a: 1 }, [null], { text: 't' }, { type: 'text', text: 'deep' }, [[]], undefined]);
const maybe = (v: unknown, p = 0.93): unknown => (chance(p) ? v : odd());
const PATHS = ['/p/proj/src/a.ts', '/p/proj/b.ts', 'src/a.ts', 'b.ts', './b.ts', '../out.ts', '/p/proj/../x', '/p/projx/y', '/p/proj', '/p/proj/..dot', '/etc/hosts', '~/.claude/CLAUDE.md', '/p/proj/.env', '/p/proj/.env.local', '.git/config', '/p/proj/keys/id_rsa', '/p/proj/a.pem', 'H/notes.md', 'H/.claude/x.md', 'H', '', '/p/proj/中/😀.ts', '/p/proj/data.db-wal', 'a\\b\\.env', '/', '.'];
let home = '';
const path = () => pick(PATHS).replace(/^H/, () => home);
const ID = () => (chance(0.04) ? pick(['x'.repeat(130), '', 'call_6']) : pick(['t1', 't2', 't3']));
const LINES = ['a', 'b', 'c', 'd', '', ' ', 'x y', '}', '{', 'é', '\r', '+a', '-b', '\\ No newline', '@@', '*** x', '😀', '\ud83d'];
const body = (n = 14): string => { const t = list(n, () => pick(LINES)).join('\n'); return t + pick(['', '\n', '\n', '\n\n']); };
const tweak = (t: string): string => { const l = t.split('\n'); for (let i = int(4); i >= 0; i--) { const at = int(l.length + 1); if (chance(0.4)) l.splice(at, int(3)); else l.splice(at, chance(0.5) ? 1 : 0, ...list(3, () => pick(LINES))); } return l.join('\n'); };
const nums = () => pick([0, 1, 2, 7, -1, 1.5, 1e9, null, 'x', undefined]);
const patch = () => maybe(list(3, () => maybe({ oldStart: nums(), oldLines: nums(), newStart: nums(), newLines: nums(), lines: maybe(list(6, () => maybe(pick([' ', '+', '-', '\\', '']) + pick(LINES))), 0.95) }, 0.96)), 0.9);
const unified = (): string => many(3, () => {
  const head = many(5, () => pick(['diff --git a/x b/x', 'diff --git x y', 'diff --git "a/x" "b/y"', 'diff --git "a\\303\\251" b/z', 'diff --git a/x "b/\\q"', 'diff --git a "b/y"', 'Index: x', 'diff -r ab12 x', 'diff -r a', 'index 1..2', '--- a/x', '+++ b/x', '--- "a/x"', '+++ /dev/null', '---', 'rename from a\nrename to b', 'rename from a', 'copy from a\ncopy to b', 'copy to b', 'new file mode 100644', 'Binary files a and b differ', '='.repeat(67), 'junk', '']) + '\n');
  const hunk = () => {
    const l = list(6, () => pick([' ', ' ', '+', '-', '-', '+', '\\', '']) + pick(['a', 'b', '', '- x']));
    const o = l.filter((x) => x === '' || ' -'.includes(x[0])).length, n = l.filter((x) => x === '' || ' +'.includes(x[0])).length;
    const s = (k: number) => (k === 1 && chance(0.5) ? '' : `,${k + (chance(0.03) ? 1 : 0)}`);
    return pick([`@@ -${int(20)}${s(o)} +${int(20)}${s(n)} @@`, `@@ -${int(20)}${s(o)} +${int(20)}${s(n)} @@ fn x`, `@@ -${int(3)}${s(o)} +${int(3)}${s(n)} @@`, chance(0.1) ? '@@ junk @@' : `@@ -1,${o} +1,${n} @@`]) + '\n' + l.join('\n') + (chance(0.8) ? '\n' : '');
  };
  return (chance(0.5) ? head : chance(0.5) ? '--- a/x\n+++ b/x\n' : '') + many(2, hunk);
});
const applyPatch = (): string => (chance(0.9) ? '*** Begin Patch\n' : '') + many(3, () => pick(['*** Add File: ', '*** Update File: ', '*** Update File: ', '*** Delete File: ', '*** Add File:']) + path() + pick(['\n', '\r\n', ' \n']) + (chance(0.2) ? `*** Move to: ${path()}\n` : '') + many(8, () => pick(['@@', '@@ fn x', ' a', '+b', '-c', '', '*** End of File', '*** x', 'junk', '\\ x', '+é']) + pick(['\n', '\n', '\r\n']))) + pick(['*** End Patch', '*** End Patch\n', '', '*** End Patch\n+more']);
const stamp = () => pick(['2026-11-01T10:00:00.000Z', '2026-11-01T10:00:01.5Z', '2026-11-02T00:00:00Z', '2025-01-01T00:00:00.000Z', '1969-12-31T23:59:59.000Z', 'junk', '', undefined, 1700000000000, null, undefined]);
const input = (tool: string): unknown => {
  if (chance(0.04)) return odd();
  const file = maybe(path(), 0.95), old = body(6);
  switch (tool) {
    case 'Edit': return { file_path: file, old_string: maybe(old), new_string: maybe(tweak(old)), ...(chance(0.2) ? { replace_all: maybe(true) } : {}) };
    case 'MultiEdit': return { file_path: file, edits: maybe(list(3, () => maybe({ old_string: pick(LINES), new_string: body(3), replace_all: chance(0.3) }))) };
    case 'Write': return { file_path: file, content: maybe(body()) };
    case 'NotebookEdit': return { notebook_path: file, new_source: body(4), ...(chance(0.6) ? { edit_mode: pick(['replace', 'insert', 'delete', '', 'other']) } : {}) };
    case 'TodoWrite': return { todos: maybe(list(4, () => maybe({ content: prose(2), status: pick(['pending', 'in_progress', 'completed', 'x', null]), activeForm: 'y' }))) };
    case 'Agent': case 'Task': return { description: maybe(prose(2)), subagent_type: maybe('Explore', 0.8), prompt: maybe(prose(4)), run_in_background: pick([true, false, undefined]) };
    case 'Bash': return { command: maybe(prose(3)), ...(chance(0.5) ? { description: maybe(prose(1)) } : {}) };
    case 'apply_patch': return pick([applyPatch(), { changes: { [path()]: { type: 'add', content: body(3) } } }]);
    default: return { [pick(['file_path', 'path', 'pattern', 'query', 'url', 'prompt', 'x', 'notebook_path', '7'])]: maybe(chance(0.5) ? path() : prose(3)), ...(chance(0.2) ? { deep: [{ a: [{ b: path() }] }, { [prose(1)]: prose(2) }] } : {}), ...(chance(0.1) ? { big: list(60, () => prose(1)) } : {}) };
  }
};
const TOOLS = ['Edit', 'Edit', 'MultiEdit', 'Write', 'Write', 'NotebookEdit', 'Read', 'Bash', 'Grep', 'TodoWrite', 'Agent', 'Task', 'WebFetch', 'mcp__srv__do', 'mcp__a__b__c', 'mcp__a', 'mcp__a__', 'NotebookRead', 'ToolSearch', 'KillShell', 'Monitor', 'Skill', '', 'x'.repeat(140), 'apply_patch'];
const content = (): unknown => pick([() => prose(), () => prose(), () => list(3, () => pick<() => unknown>([() => ({ type: 'text', text: maybe(prose()) }), () => ({ type: 'image', source: {} }), () => ({ type: 'tool_reference', tool_name: 'x' }), odd])()), odd])();
const ATTACH = ['instructions', 'skill_listing', 'invoked_skills', 'deferred_tools_delta', 'agent_listing_delta', 'mcp_instructions_delta', 'file', 'hook_additional_context', 'hook_system_message', 'session_context', 'total_tokens_reminder', 'silent_turn_reminder', 'model', 'environment', 'date', 'prompt_snapshot'];
const claude = (): unknown => {
  const extra = { timestamp: stamp(), ...(chance(0.05) ? { isSidechain: maybe(true, 0.7) } : {}), ...(chance(0.1) ? { uuid: 'u' + int(5), requestId: 'r' + int(4) } : {}) };
  const assistant = () => {
    const blocks = list(4, () => maybe(pick<() => unknown>([() => ({ type: 'text', text: maybe(prose()) }), () => ({ type: 'thinking', thinking: maybe(prose()) }), () => ({ type: 'redacted_thinking', data: 'x' }), () => { const t = pick(TOOLS); return { type: 'tool_use', id: maybe(ID(), 0.97), name: maybe(t, 0.97), input: input(t) }; }, () => { const t = pick(['Edit', 'Write']); return { type: 'tool_use', id: ID(), name: t, input: input(t) }; }])(), 0.97));
    const n = () => maybe(pick([0, 1, 100, 2500, 40000, 80000, 120000, 3.5, -5]), 0.97);
    return { type: 'assistant', ...extra, ...(chance(0.05) ? { isApiErrorMessage: true } : {}), ...(chance(0.1) ? { thinkingDurationMs: maybe(int(9000)) } : {}), message: maybe({ role: maybe('assistant'), id: maybe('m' + int(6), 0.9), model: pick(['claude-x', '<synthetic>', undefined]), content: chance(0.9) ? blocks : content(), usage: maybe({ input_tokens: n(), cache_read_input_tokens: n(), cache_creation_input_tokens: n(), output_tokens: n() }, 0.9) }, 0.98) };
  };
  const user = () => {
    const result = () => ({ type: 'tool_result', tool_use_id: maybe(ID(), 0.97), content: content(), ...(chance(0.15) ? { is_error: maybe(true, 0.8) } : {}) });
    const c = pick<() => unknown>([() => prose(), () => [result()], () => [result()], () => list(3, () => maybe(pick<() => unknown>([result, () => ({ type: 'text', text: maybe(prose()) }), () => ({ type: 'image', source: { data: 'x' } })])(), 0.97)), odd])();
    return { type: 'user', ...extra, ...(chance(0.12) ? { isMeta: maybe(true, 0.8) } : {}), ...(chance(0.05) ? { isCompactSummary: true } : {}), ...(chance(0.5) ? { toolUseResult: maybe({ ...(chance(0.6) ? { structuredPatch: patch() } : {}), ...(chance(0.5) ? { originalFile: maybe(body(6), 0.8) } : {}), ...(chance(0.3) ? { type: pick(['create', 'update', 'x']) } : {}) }, 0.9) } : {}), message: maybe({ role: maybe('user'), content: c }, 0.98) };
  };
  const system = () => pick<() => unknown>([
    () => ({ type: 'system', subtype: 'compact_boundary', compactMetadata: maybe({ trigger: pick(['auto', 'manual', '']) }, 0.8), ...extra }),
    () => ({ type: 'system', subtype: 'local_command', content: maybe(prose()), ...extra }),
    () => ({ type: 'system', subtype: 'informational', level: pick(['warning', '', 'x'.repeat(130), 3]), content: maybe(prose()), ...extra }),
    () => ({ type: 'summary', summary: prose(), ...extra }), () => ({ type: 'system', subtype: 'x', ...extra }),
  ])();
  const attachment = () => { const t = pick(ATTACH), v = () => pick<() => unknown>([() => prose(), () => list(3, () => prose(1)), odd])(); return { type: 'attachment', ...extra, attachment: maybe({ type: t, filename: maybe(path()), files: chance(0.8) ? list(3, () => maybe({ path: maybe(path()), type: maybe(pick(['User', 'Project', ''])), content: prose() })) : v(), content: v(), skills: v(), addedLines: v(), addedBlocks: v(), context: v(), text: v(), snapshot: v(), date: v() }, 0.95) }; };
  const shape = () => ({ type: 'api-request-shape', ...extra, shape: maybe({ system: prose(), tools: maybe(list(4, () => maybe({ name: maybe(pick(TOOLS)), description: prose() }))) }, 0.95) });
  return pick<() => unknown>([assistant, assistant, assistant, user, user, user, user, system, attachment, shape, () => ({ role: pick(['user', 'assistant']), content: content(), ...extra }), odd])();
};
const codex = (): unknown => {
  const blocks = () => maybe(list(3, () => maybe({ type: pick(['input_text', 'output_text', 'input_image', 'image', 'x']), text: maybe(prose(), 0.95) }, 0.96)));
  const id = () => maybe(ID(), 0.97);
  const args = () => pick<() => unknown>([() => JSON.stringify(input(pick(TOOLS))), () => JSON.stringify({ command: maybe(['apply_patch', maybe(applyPatch(), 0.95)], 0.95) }), () => ({ command: ['apply_patch', applyPatch()] }), () => JSON.stringify({ command: ['bash', '-lc', prose(2)], workdir: path() }), () => prose(2), odd])();
  const call = () => pick<() => unknown>([
    () => ({ type: 'function_call', call_id: id(), name: maybe(pick(['shell', 'exec_command', 'apply_patch'])), arguments: args() }),
    () => ({ type: 'function_call', call_id: id(), name: 'update_plan', arguments: JSON.stringify({ plan: maybe(list(3, () => maybe({ step: prose(1), status: pick(['pending', 'in_progress', 'completed', 'x']) }))) }) }),
    () => ({ type: 'function_call', call_id: id(), name: 'spawn_agent', arguments: JSON.stringify({ message: maybe(prose()), task_name: maybe(prose(1)) }) }),
    () => ({ type: 'custom_tool_call', call_id: id(), name: pick(['apply_patch', 'apply_patch', 'other', '']), input: maybe(applyPatch()) }),
    () => ({ type: 'local_shell_call', call_id: pick([ID(), undefined]), id: ID(), action: maybe({ command: [prose(1)] }) }),
  ])();
  const output = () => ({ type: pick(['function_call_output', 'custom_tool_call_output']), call_id: id(), output: pick<() => unknown>([() => prose(), blocks, () => ({ content: pick([prose(), blocks(), 3]), success: pick([true, false, undefined]) }), () => JSON.stringify({ output: maybe(prose()), metadata: maybe({ exit_code: pick([0, 1, '1', null]) }) }), () => '{bad', odd])() });
  const change = () => pick<() => unknown>([() => ({ type: 'add', content: maybe(body()) }), () => ({ type: 'delete', content: maybe(body()) }), () => ({ type: 'update', unified_diff: maybe(unified()), move_path: pick([null, undefined, path()]) }), odd])();
  const item = () => ({ type: 'event_msg', payload: { type: 'item_completed', item: maybe({ type: 'FileChange', id: id(), status: pick(['completed', 'completed', 'completed', 'failed', undefined]), stdout: maybe(prose(1)), stderr: maybe(prose(1)), changes: maybe(Object.fromEntries(list(3, () => [path() || 'x', change()]))) }) } });
  const rec = pick<() => any>([
    () => ({ type: 'response_item', payload: { type: 'message', role: pick(['user', 'assistant', 'developer']), content: blocks() } }),
    () => ({ type: 'response_item', payload: { type: 'reasoning', summary: blocks(), encrypted_content: 'x' } }),
    () => ({ type: 'response_item', payload: call() }), () => ({ type: 'response_item', payload: call() }), () => ({ type: 'response_item', payload: output() }), () => ({ type: 'response_item', payload: output() }),
    ...(fileChanges ? [item, item] : []),
    () => ({ type: 'event_msg', payload: { type: 'turn_aborted' } }), () => ({ type: 'turn_context', payload: { model: pick(['gpt', '', undefined]), effort: pick(['high', '', 3]) } }),
    () => ({ type: 'compacted', payload: {} }), () => ({ type: 'session_meta', payload: { id: 'x' } }), () => ({ type: 'x', payload: odd() }),
  ])();
  return { timestamp: stamp(), ...(rec ?? {}) };
};
let fileChanges = true;
const lineOf = (cli: string): Buffer => {
  const bad = (): Buffer => pick([() => Buffer.from('not json'), () => Buffer.from(''), () => Buffer.from('  '), () => Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), () => Buffer.from('{"type":"user","message":{"content":"' + '\\u'), () => Buffer.from('"tool_use"'), () => Buffer.concat([Buffer.from('{"type":"user","timestamp":"2026-11-01T10:00:00Z","message":{"content":"b'), Buffer.from([0xe4, 0xb8, 0xff, 0x80]), Buffer.from('"}}')])])();
  if (chance(0.06)) return bad();
  // Node's transcript route stops at a line that is null, and so does the port: rare, or nothing else is seen.
  let r = cli === 'codex' ? codex() : claude();
  if (r == null && chance(0.97)) r = {};
  return Buffer.from(JSON.stringify(r) ?? 'null');
};
const lines = (cli: string, n: number): Buffer => Buffer.concat([...list(n, () => Buffer.concat([lineOf(cli), Buffer.from(chance(0.95) ? '\n' : '\r\n')])), chance(0.3) ? lineOf(cli) : Buffer.from(''), Buffer.from(chance(0.02) ? '\n\n' : '')]);
const UUID = '0a1b2c3d-0000-4000-8000-00000000000a';
const norm = (v: any, tags: string[]): any => {
  if (!v || typeof v !== 'object' || !('hasMore' in v)) return v;
  const of = (c: unknown) => { if (typeof c !== 'string') return c; const at = c.lastIndexOf(':'), t = c.slice(0, at); if (!tags.includes(t)) tags.push(t); return `#${tags.indexOf(t)}${c.slice(at)}`; };
  return { ...v, before: of(v.before), after: of(v.after) };
};
type Step = Record<string, any>;
const build = (i: number): { home: string; config?: string; steps: Step[] } => {
  home = join(dir, `c${i}`);
  const cli = chance(0.25) ? 'codex' : 'claude'; fileChanges = chance(0.6);
  const id = chance(0.94) ? UUID : pick(['plain-id', 'term-1', 'a/b', '']);
  const project = pick(['/p/proj', '/p/proj', '/p/proj', '/p/pr.oj', home, join(home, '.claude'), '/p/proj/', '']);
  const enc = '-' + (project || '/p/proj').replace(/^\//, '').replace(/\//g, '-');
  const config = chance(0.15) ? pick([join(home, 'cfg'), '~/cfg', '~', ' ' + join(home, 'cfg') + ' ', '']) : undefined;
  const places = [`${home}/.claude/projects/${enc}/${id}.jsonl`, `${home}/.claude/projects/${enc.slice(1)}/${id}.jsonl`, `${home}/.claude/projects/-other/${id}.jsonl`, `${home}/cfg/projects/x/${id}.jsonl`, `${home}/elsewhere/${id}.jsonl`, `${home}/.claude/projects/${enc}/reported.jsonl`, `${home}/.claude/projects/${enc}/reported.log`];
  const rollout = `${home}/.codex/sessions/2026/${pick(['11', '12'])}/0${1 + int(3)}/rollout-2026-11-01T00-00-00-${id}.jsonl`;
  const file = cli === 'codex' ? rollout : places[chance(0.75) ? 0 : int(places.length)];
  const card: Step = { sessionId: id, ...(project ? { projectPath: project } : {}), ...(chance(0.5) ? { transcriptPath: chance(0.8) ? file : pick(places) } : {}), ...(chance(0.8) ? { cliSource: pick([cli, cli, cli, cli, cli, ` ${cli.toUpperCase()} `, cli, 'gemini', '']) } : { startupCommand: cli }), ...(chance(0.1) ? { sshHost: pick(['localhost', ' LOCALHOST', '127.0.0.1', '::1', ' ', 'mini.local', '', null]) } : {}), subagents: ['a1', 'ab-2', 'x y'].filter(() => chance(0.85)).map((agentId) => maybe({ agentId })), status: 'waiting' };
  const steps: Step[] = [];
  const write = (p: string, b: Buffer, how = 'w') => steps.push({ do: how, path: p, data: b.toString('latin1') });
  write(file, lines(cli, pick([0, 8, 25, 60, 120])));
  if (chance(0.2)) write(pick(places), lines('claude', 4));
  if (chance(0.15)) { const at = pick(places); steps.push({ do: 'link', path: at, to: chance(0.5) ? pick(places) : `${home}/elsewhere/t.jsonl` }); }
  const runs = [`${home}/.claude/projects/${enc}/${id}/subagents/agent-a1.jsonl`, `${home}/.claude/projects/${enc}/${id}/subagents/agent-ab-2.jsonl`, `${home}/.claude/projects/${enc}/older/subagents/agent-a1.jsonl`, `${home}/.claude/projects/${enc}/reported/subagents/agent-a1.jsonl`, `${home}/elsewhere/${id}/subagents/agent-a1.jsonl`, `${home}/.claude/projects/-other/${id}/subagents/agent-a1.jsonl`];
  const task = () => Buffer.concat([Buffer.from(JSON.stringify(pick<() => unknown>([() => ({ type: 'user', message: { role: 'user', content: prose(4) } }), () => ({ type: 'user', message: { content: list(3, () => ({ type: 'text', text: prose(2) })) } }), claude, () => ({ type: 'user', message: { role: 'user', content: 'z'.repeat(pick([65535, 65536, 65537, 70000, 2 ** 20])) } })])()) ?? 'null'), Buffer.from(chance(0.95) ? '\n' : '')]);
  if (id && !id.includes('/') && chance(0.8)) for (const r of runs) if (chance(0.5)) write(r, Buffer.concat([task(), lines('claude', pick([0, 4, 20]))]));
  const scan = () => pick([undefined, undefined, undefined, 300, 1000, 4000, 20000]);
  let last = -1;
  const chat = () => {
    const before = last >= 0 && chance(0.5), raw = chance(0.06) ? pick(['x', 'abc:1', ':', 'a:b', '1:99999999999999999999', 'a:-1', 'a:1.5', '0:0', '']) : undefined;
    steps.push({ do: 'chat', card, ...(raw !== undefined ? { [pick(['before', 'after'])]: raw } : before ? { [pick(['fromBefore', 'fromAfter'])]: last } : {}), ...(chance(0.3) ? { limit: pick([1, 2, 5, 50]) } : {}), scan: scan(), ...(chance(0.1) ? { cap: pick([1, 5, 100, 20000]) } : {}) });
    last = steps.length - 1;
  };
  const sub = () => steps.push({ do: 'subagent', card, agent: chance(0.85) ? pick(['a1', 'a1', 'ab-2']) : pick(['x y', 'zz', '..']), ...(chance(0.6) ? { [pick(['before', 'from'])]: pick([0, 10, 400, 2000, 20000, 1e9, 999999999999999]) } : {}), ...(chance(0.4) ? { limit: pick([1, 3, 20]) } : {}), scan: scan() });
  const ops: Array<() => void> = [chat, chat, chat, sub, sub, ...['changes', 'changes', 'context', 'usage', 'transcript', 'transcript', 'locate'].map((d) => () => { steps.push({ do: d, card }); })];
  for (let k = 3 + int(9); k > 0; k--) {
    if (chance(0.25)) {
      const more = () => lines(cli, pick([1, 4, 10, 40]));
      pick<() => void>([() => write(file, more(), 'a'), () => write(file, more(), 'a'), () => write(file, more(), 'a'), () => write(file, more()), () => write(file + '.new', more()) as any && steps.push({ do: 'rename', path: file + '.new', to: file }), () => { if (chance(0.4)) steps.push({ do: 'rm', path: file }); }, () => write(runs[0], lines('claude', 4), 'a')])();
    } else pick(ops)();
  }
  return { home, config, steps };
};
const small = (): Step => {
  const t = body(), fn = pick(['content', 'content', 'snippet', 'rewrite', 'unified', 'unified', 'patch', 'added']);
  const other = chance(0.8) ? tweak(t) : body();
  return { fn, args: fn === 'unified' ? [unified()] : fn === 'patch' ? [applyPatch()] : fn === 'added' ? [t] : [t, other] };
};
const run = async (c: ReturnType<typeof build>): Promise<unknown[]> => {
  process.env.HOME = c.home;
  if (c.config === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = c.config;
  resetTranscriptLocatorCache(); resetContextBreakdownCache(); resetSessionUsageCache();
  const out: unknown[] = [], raws: any[] = [], tags: string[] = [];
  for (const s of c.steps) {
    const gone = (e: any) => (e?.code === 'ENOENT' ? 'gone' : e instanceof CursorError ? 'cursor' : 'failed');
    const where = async () => (await locateTranscript(s.card)) as { cli: string; path: string } | null;
    const claudeAt = async () => { const l = await where(); return l?.cli === 'claude' ? l.path : null; };
    let v: any = null, raw: any;
    try {
      switch (s.do) {
        case 'w': mkdirSync(dirname(s.path), { recursive: true }); if (existsSync(s.path)) resetSessionUsageCache(); rmSync(s.path, { force: true }); writeFileSync(s.path, Buffer.from(s.data, 'latin1')); break;
        case 'a': appendFileSync(s.path, Buffer.from(s.data, 'latin1')); break;
        case 'rename': resetSessionUsageCache(); renameSync(s.path, s.to); break;
        case 'rm': rmSync(s.path, { force: true }); break;
        case 'link': mkdirSync(dirname(s.path), { recursive: true }); rmSync(s.path, { force: true }); symlinkSync(s.to, s.path); break;
        case 'locate': v = [transcriptCliOf(s.card), await where()]; break;
        case 'chat': {
          const l = await where();
          if (!l) { v = { entries: [], before: null, after: null, cli: transcriptCliOf(s.card), hasMore: false }; break; }
          const of = s.fromBefore ?? s.fromAfter, prev = of === undefined ? undefined : raws[of];
          const cursor = s.before ?? s.after ?? (prev ? (s.fromBefore !== undefined ? prev.before : prev.after) : undefined);
          const key = s.before !== undefined || s.fromBefore !== undefined ? 'before' : 'after';
          raw = await (l.cli === 'codex' ? readCodexChatPage : readClaudeChatPage)(l.path, { ...(cursor != null ? { [key]: cursor } : {}), ...(s.limit ? { limit: s.limit } : {}), ...(s.scan ? { scanBytes: s.scan } : {}), ...(s.cap ? { assistantCap: s.cap } : {}), markSecrets: true, projectRoot: s.card.projectPath || null });
          v = norm({ ...raw, cli: l.cli }, tags); break;
        }
        case 'changes': { const l = await where(); v = l ? await buildSessionChanges(l, s.card.projectPath || '') : null; if (v) v = { ...v, files: v.files.map((f: any) => ({ ...f, path: f.path.toWellFormed() })) }; break; } // No file has half a character in its name.
        case 'context': { const p = await claudeAt(); v = p ? await readContextBreakdown(p, { projectRoot: s.card.projectPath || null }) : null; break; }
        case 'usage': { const p = await claudeAt(); const t = p ? await readSessionUsage(p) : null; v = t ? { totals: t } : {}; break; }
        case 'transcript': {
          if (!s.card.projectPath || transcriptCliOf(s.card) !== 'claude') { v = []; break; }
          v = await markTranscriptSecrets(readClaudeTranscript(s.card.sessionId || 'asked', s.card.projectPath, s.card.transcriptPath ?? null), await where(), s.card.projectPath); break;
        }
        case 'subagent': {
          if (!SUBAGENT_ID_RE.test(s.agent) || !s.card.subagents.some((r: any) => r?.agentId === s.agent)) { v = 'none'; break; }
          const f = await findSubagentTranscript(s.card, s.agent);
          if (!f) break;
          const page = await readSubagentTranscriptPage(f, { ...(s.before !== undefined ? { before: s.before } : {}), ...(s.from !== undefined ? { from: s.from } : {}), ...(s.limit ? { limit: s.limit } : {}), ...(s.scan ? { scanBytes: s.scan } : {}) });
          v = { ...page, entries: await markTranscriptSecrets(page.entries, { cli: 'claude', path: f }, s.card.projectPath) };
        }
      }
    } catch (e) { v = ['w', 'a', 'rename', 'rm', 'link'].includes(s.do) ? null : gone(e); }
    raws.push(raw ?? null); out.push(v);
  }
  return out;
};
const fns: Record<string, (...a: any[]) => unknown> = { content: diffs.contentHunks, snippet: diffs.snippetHunks, rewrite: (a, b) => [diffs.rewriteHunks(a, b, true), diffs.rewriteHunks(a, b, false)], unified: diffs.unifiedHunks, patch: diffs.parseApplyPatch, touch: (v, root, h) => { process.env.HOME = h; const t = secretTouch(v, root); return [t && (t.content ? t.paths : 'named'), typeof v === 'string' ? pathLooksSecretIn(v, root) : null]; }, added: (t) => [diffs.allAdded(t), diffs.allRemoved(t)] };
// Past every budget: pages, chunks, entries, files, hunks and contents.
const large = (i: number): { home: string; config?: string; steps: Step[] } => {
  home = join(dir, `big${i}`);
  const file = `${home}/.claude/projects/-p-proj/${UUID}.jsonl`, card: Step = { sessionId: UUID, projectPath: '/p/proj', transcriptPath: file, cliSource: 'claude', subagents: [] };
  let t = Date.parse('2026-11-01T00:00:00Z');
  const of = (r: object) => JSON.stringify({ timestamp: new Date((t += 1000)).toISOString(), ...r }) + '\n';
  const use = (id: string, name: string, input2: object) => of({ type: 'assistant', message: { role: 'assistant', id: `m${id}`, usage: { input_tokens: 10 + int(5000), output_tokens: int(99) }, content: [{ type: 'tool_use', id, name, input: input2 }] } }) ;
  const result = (id: string, more: object = {}) => of({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, ...more });
  const edit = (id: string, name: string, input2: object) => use(id, name, input2) + result(id);
  const said = (n: number, pad = 0) => of({ type: 'user', message: { role: 'user', content: `said ${n} ${'中x'.repeat(pad)}` } });
  const row = 'a line of text\n', wide = row.repeat(80_000);
  const parts = [
    use('far', 'Read', { file_path: '/p/proj/.env' }), use('far2', 'Read', { file_path: '/p/proj/a.ts' }),
    ...Array.from({ length: 1300 }, (_, n) => said(n)),
    edit('w1', 'Write', { file_path: '/p/proj/wide.txt', content: wide }), edit('w2', 'Edit', { file_path: '/p/proj/wide.txt', old_string: 'a line', new_string: 'b line' }), edit('w3', 'Write', { file_path: '/p/proj/wide.txt', content: wide + 'x\n' }),
    edit('w4', 'Write', { file_path: '/p/proj/half.txt', content: row.repeat(30_000) }), edit('w5', 'Write', { file_path: '/p/proj/half.txt', content: row.repeat(30_001) }), edit('w6', 'Edit', { file_path: '/p/proj/half.txt', old_string: row, new_string: 'z\n', replace_all: true }),
    ...Array.from({ length: 205 }, (_, n) => edit(`f${n}`, 'Write', { file_path: `/p/proj/f${n}.ts`, content: row.repeat(1 + int(4)) })),
    ...(i % 2 ? [of({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' } })] : []),
    ...Array.from({ length: 60 }, (_, n) => said(n, 70_000)),
    use('near', 'Read', { file_path: '~/.ssh/id_rsa' }), ...Array.from({ length: 900 }, (_, n) => said(n)),
    result('far'), result('far2'), result('near'), result('never'), result('far'),
  ];
  const at = 900 + int(300), steps: Step[] = [{ do: 'w', path: file, data: Buffer.from(parts.slice(0, at).join('')).toString('latin1') }];
  const ask = () => { for (const d of ['changes', 'context', 'usage', 'transcript']) steps.push({ do: d, card }); };
  const page = (more: object = {}) => steps.push({ do: 'chat', card, ...more });
  ask(); page();
  steps.push({ do: 'a', path: file, data: Buffer.from(parts.slice(at).join('')).toString('latin1') });
  page({ fromAfter: steps.length - 2 }); page({ fromAfter: steps.length - 1 }); page(); page({ limit: 1 }); page({ limit: 3 }); page({ fromBefore: steps.length - 1 }); page({ fromBefore: steps.length - 1, limit: 200 }); page({ scan: 400 }); ask();
  return { home, steps };
};
const images = ['<image', '</image', ' <image ', '<image>', '</image >', '<image x>', '<image x> y', '<image>>', '<imagex>', '<image/>'].map((t) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] } }));
const wrapped = (): { home: string; config?: string; steps: Step[] } => {
  home = join(dir, 'wrapped');
  return { home, steps: [{ do: 'w', path: `${home}/.codex/sessions/2026/11/01/rollout-2026-11-01T00-00-00-${UUID}.jsonl`, data: images.map((r) => `${JSON.stringify(r)}\n`).join('') }, { do: 'chat', card: { sessionId: UUID, projectPath: '/p/proj', cliSource: 'codex' } }] };
};
// One to six records, each from what the readers branch on: every rule is met often, alone.
const tiny = (i: number): { home: string; config?: string; steps: Step[] } => {
  home = join(dir, `t${i}`);
  const codexOne = chance(0.3), id = UUID, file = codexOne ? `${home}/.codex/sessions/2026/11/01/rollout-2026-11-01T00-00-00-${id}.jsonl` : `${home}/.claude/projects/-p-proj/${id}.jsonl`;
  const card: Step = { sessionId: id, projectPath: pick(['/p/proj', '/p/proj', '/p/.git', home]), cliSource: codexOne ? 'codex' : 'claude', subagents: [] };
  let t = Date.parse('2026-11-01T00:00:00Z');
  const of = (r: object) => JSON.stringify({ timestamp: new Date((t += 1000)).toISOString(), ...r }) + pick(['\n', '\n', '\r\n']);
  const n16 = (k: number) => '😀'.repeat(k / 2);
  const said = (): string => pick<() => string>([() => pick(TEXT) + pick(['', ' ', '\n', 'x', ' y']) + (chance(0.5) ? pick(TEXT) : ''), () => `<command-name>${pick(['/x', ' /y ', '', ' '])}</command-name><command-args>${pick(['', ' ', ' do it ', 'x'])}</command-args>${pick(['', '<local-command-stdout> o </local-command-stdout>', '<local-command-stdout></local-command-stdout><local-command-stderr>e</local-command-stderr>'])}`, () => pick(['', ' ']) + `<local-command-${pick(['stdout', 'stderr'])}>${pick(['', ' ', ' out '])}</local-command-${pick(['stdout', 'stderr'])}>`, () => `<task-notification>${pick(['', '<status> done </status>', '<status></status>', '<status>a<b</status>', '<status><status>x</status>'])}`, () => `${pick(['', ' '])}Base directory for this skill:${pick(['', ' ', '\n'])}${pick(['', '/a/b/c/', '\\x\\y', '/', '///', '/a b'])}`, () => `${pick(['#', '# ', '#  '])}AGENTS.md${pick(['', ' x', '2', '.', '_'])}`, () => `<${pick(['a', '1a', 'a-b', '-a', 'é', ''])}${pick(['>', ' x', '', '/', '\n'])}`, () => 'x' + n16(pick([16382, 16384, 16386])), () => n16(pick([16384, 16386])), prose])();
  const big = (): string => 'y' + n16(pick([100, 2000, 2048, 4094, 4096, 4098, 6000, 70000]));
  const inputs = (): unknown => pick<() => unknown>([() => ({ x: big() }), () => ({ a: list(40, () => 'z'.repeat(pick([60, 70, 130]))) }), () => { let deep: unknown = big(); for (let k = pick([1, 5, 19, 20, 21, 22]); k > 0; k--) deep = { d: deep }; return deep; }, () => big(), () => list(700, () => 'q'), () => input(pick(TOOLS))])();
  const use = (c: string, name: string, v: unknown) => of({ type: 'assistant', message: { id: `m${c}`, role: 'assistant', usage: { input_tokens: 10 + int(5000), output_tokens: 1 }, content: [...(chance(0.2) ? [{ type: 'thinking', thinking: 'ab' }, { type: 'thinking', thinking: 'c' }] : []), { type: 'tool_use', id: c, name, input: v }] }, ...(chance(0.2) ? { thinkingDurationMs: 5 } : {}) });
  const result = (c: string, more: object = {}) => of({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: c, content: pick<unknown>(['ok', said(), [{ type: 'text', text: 'r' }, { type: 'image' }], null, 7]), ...(chance(0.1) ? { is_error: true } : {}) }, ...(chance(0.08) ? [{ type: 'tool_result', tool_use_id: 'other', content: '' }] : [])] }, ...more });
  // A file written, then changed where it holds the same text more than once.
  const edits = (): string[] => {
    const name = pick(['/p/proj/a.ts', 'a.ts', '/p/proj/b.ts', '/out/c.ts']), row = pick(['a', 'b', 'x y']), text0 = list(6, () => pick([row, row, 'c', ''])).join('\n') + pick(['', '\n']);
    const patched = () => (chance(0.5) ? { toolUseResult: { ...(chance(0.6) ? { structuredPatch: patch() } : {}), ...(chance(0.5) ? { originalFile: chance(0.5) ? text0 : body(4) } : {}), ...(chance(0.4) ? { type: pick(['create', 'update']) } : {}) } } : {});
    const step = (k: number): string => {
      const c = `c${k}`, next = text0.split(row).join(pick(['z', row + 'q']));
      const [tool, v] = pick<() => [string, unknown]>([() => ['Write', { file_path: name, content: chance(0.5) ? text0 : next }], () => ['Edit', { file_path: name, old_string: pick([row, row, '', 'none', text0]), new_string: pick(['z', '', row + row]), ...(chance(0.5) ? { replace_all: true } : {}) }], () => ['MultiEdit', { file_path: name, edits: list(2, () => ({ old_string: pick([row, 'z', '']), new_string: pick(['z', 'w']), replace_all: chance(0.5) })) }], () => ['NotebookEdit', { notebook_path: name, new_source: text0, ...(chance(0.7) ? { edit_mode: pick(['replace', 'insert', 'delete']) } : {}) }]])();
      return use(c, tool, v) + (chance(0.9) ? result(c, patched()) : '');
    };
    return Array.from({ length: 2 + int(3) }, (_, k) => step(k));
  };
  const codexEdit = (): string[] => Array.from({ length: 1 + int(3) }, (_, k) => {
    const name = pick(['/p/proj/a.ts', 'a.ts']), old = body(4);
    const change = pick([{ type: 'add', content: old }, { type: 'delete', content: old }, { type: 'update', unified_diff: unified(), move_path: pick([null, 'b.ts']) }]);
    return pick([() => of({ type: 'response_item', payload: { type: 'custom_tool_call', call_id: `k${k}`, name: 'apply_patch', input: applyPatch() } }) + of({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: `k${k}`, output: pick(['ok', 'Script failed', JSON.stringify({ output: 'x', metadata: { exit_code: pick([0, 1]) } })]) } }), () => of({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', id: `k${k}`, status: pick(['completed', 'failed']), stdout: pick(['', 'so']), stderr: pick(['', 'se']), changes: { [name]: change } } } })])();
  });
  const one = (): string => pick<() => string>(codexOne ? [
    () => of({ type: 'response_item', payload: { type: 'message', role: pick(['user', 'assistant']), content: list(3, () => pick<unknown>([{ type: 'input_text', text: said() }, { type: 'output_text', text: `${pick(['', 'hi '])}<oai-mem-citation>x</oai-mem-citation>${pick(['', ' y'])}` }, { type: 'input_image' }])) } }),
    () => of({ type: 'response_item', payload: { type: 'function_call', call_id: 'k', name: pick(['shell', 'update_plan']), arguments: JSON.stringify(pick<unknown>([{ plan: list(3, () => pick<unknown>([{ step: 's', status: pick(['', 'x']) }, [1], null, 3])) }, inputs()])) } }), () => codexEdit().join(''), () => Buffer.from(JSON.stringify(codex())) + '\n',
  ] : [
    () => of({ type: 'user', message: { role: 'user', content: said() }, ...(chance(0.2) ? { isMeta: true } : {}) }), () => of({ type: 'user', message: { role: 'user', content: list(3, () => pick<unknown>([{ type: 'text', text: said() }, { type: 'image' }])) } }),
    () => of({ type: 'system', subtype: 'local_command', content: said() }), () => of({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said() }] } }),
    () => of({ type: pick(['user', 'system', 'x']), isCompactSummary: true, message: { role: 'user', content: said() } }),
    () => use('k', pick(TOOLS), inputs()) + (chance(0.6) ? result('k') : ''), () => use('k', 'TodoWrite', { todos: list(3, () => pick<unknown>([{ content: said(), status: pick(['', 'x', undefined]) }, [1], null, 3])) }),
    () => use('k', pick(['Read', 'Bash', 'Grep']), { [pick(['file_path', 'path', 'notebook_path', 'command', 'x'])]: pick(SECRETS) }) + result('k'), () => edits().join(''), () => edits().join(''), () => JSON.stringify(claude() ?? {}) + '\n',
    () => of({ type: 'attachment', attachment: { type: pick(ATTACH), content: pick([said(), '', null, []]), filename: pick(PATHS), files: [{ path: `${home}/${pick(['', 'x.md'])}`, type: pick(['User', 'Project']), content: said() }, { path: pick([home, `${home}x/y`, '/p/proj/z.md']), content: 'm' }] } }),
  ])();
  const some = () => Buffer.from(Array.from({ length: 1 + int(4) }, one).join(''));
  const steps: Step[] = [{ do: 'w', path: file, data: some().toString('latin1') }];
  const look = () => { for (const d of chance(0.7) ? ['chat', 'changes', 'context'] : ['transcript', 'changes']) steps.push({ do: d, card, ...(d === 'chat' && chance(0.3) ? { limit: pick([1, 2]), scan: pick([200, 900, undefined]) } : {}) }); };
  look();
  if (chance(0.4)) { steps.push(pick<() => Step>([() => ({ do: 'a', path: file, data: some().toString('latin1') }), () => ({ do: 'w', path: file, data: some().toString('latin1') })])()); look(); }
  return { home, steps };
};
const SECRETS = ['.env', '.ENV', '.env.local', '.envx', '.env.\nx', '.env\n', 'id_rsa', 'ID_RSA', 'id_rsa.pub', 'id_rsax', 'id_ed25519', 'a.pem', 'A.PEM', '\na.pem', 'a.key', 'a.gpg', 'a.db', 'a.db-wal', 'a.dbx', 'a.db.bak', 'a.sqlite3', 'credentials', 'credentials.json', 'credentials.x', '.ssh', '.git', '.gitx', '.config', 'keychains', 'Keychains', 'src', 'a.ts', '..', '.', '', '~', 'x y', '\u2028.env', '.env\u2028', 'İ.pem', 'K.key'];
const secretPath = (): string => pick(['', '/', '/', '~/', '~', '~x/', '/p/proj/', '/p/.git/', '/h/', '/h/.ssh/', '../']) + list(3, () => pick(SECRETS)).join(pick(['/', '/', '/', '\\', '//']));
const secretInput = (depth = 0): unknown => pick<() => unknown>([secretPath, secretPath, () => list(3, () => pick(['cat', 'x', '--f'])).join(' ') + pick([' ', '"', "'", '`', '|', ';', '&', '<', '>', '(', ')', '=', ',', '{', '}', '[', ']', '\u00a0', ':', '\\']) + secretPath(), () => ({ [pick(['file_path', 'path', 'notebook_path', 'x', 'command'])]: pick([secretPath(), '', 5, null]), [pick(['path', 'notebook_path', 'y'])]: secretPath() }), () => applyPatch(), () => ({ changes: { [secretPath()]: 1 } }), () => ({ changes: pick([5, null, [], {}]), path: secretPath() }), () => `*** Begin Patch\n*** ${pick(['Add', 'Update', 'Delete', 'Move'])} File: ${secretPath()}${pick(['\n', '\r\n', '"', "'", '`', '\\', ''])}x`, () => { let v: unknown = secretPath(); for (let k = pick([1, 6, 7, 8, 9, 10]); k > 0; k--) v = chance(0.5) ? [v] : { k: v }; return v; }, () => (depth < 2 ? [secretInput(depth + 1), secretInput(depth + 1)] : 0), odd])();
const secretSmall = (): Step => ({ fn: 'touch', args: [secretInput() ?? null, pick(['/p/proj', '/p/proj/', '/p/.git', '/p/a/../proj', '', 'rel', '/', '/h', null]), pick(['/h', '/h/.ssh', '/', '/p/proj'])] });
const cases = [wrapped(), large(0), large(1), ...Array.from({ length: N * 6 }, (_, i) => tiny(i)), ...Array.from({ length: N }, (_, i) => build(i))], smalls = [...Array.from({ length: N * 4 }, small), ...Array.from({ length: N * 20 }, secretSmall)];
const clean = () => { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); };
clean();
const want: string[] = [];
for (const c of cases) want.push(...(await run(c)).map((v) => JSON.stringify(v ?? null)));
const smallWant = smalls.map((s) => JSON.stringify(fns[s.fn](...s.args) ?? null));
clean();
const given = [...cases, ...smalls].map((c) => JSON.stringify(c)).join('\n');
const got = execFileSync(bin, { input: given, maxBuffer: 2 ** 31 - 1, env: { ...process.env, HOME: dir } }).toString().trimEnd().split('\n');
clean();
const steps = cases.flatMap((c, k) => c.steps.map((s) => ({ ...s, k }))), all = [...steps, ...smalls.map((s) => ({ ...s, do: s.fn, k: -1 }))], expect = [...want, ...smallWant];
let wrong = 0; const by: Record<string, number> = {}, empty: Record<string, number> = {};
if (got.length !== expect.length) { console.log(`${got.length} answers for ${expect.length}`); wrong++; }
expect.forEach((w, i) => {
  const d = all[i].do; by[d] = (by[d] ?? 0) + 1;
  if (/^(null|\[\]|\{\}|"none"|"gone"|\{"entries":\[\].*)$/.test(w)) empty[d] = (empty[d] ?? 0) + 1;
  if (w === got[i]) return;
  if (++wrong > 4) return;
  let at = 0; while (w[at] === got[i]?.[at] && at < w.length) at++;
  const show = (t: string) => (t ?? '').slice(Math.max(0, at - 120), at + 160);
  console.log(`${d} (case ${all[i].k}) ${JSON.stringify({ ...all[i], data: undefined, card: all[i].card && { ...all[i].card } }).slice(0, 700)}\n  node ${show(w)}\n  rust ${show(got[i])}`);
});
console.log(wrong ? `${wrong} of ${expect.length} DIFFER` : `all ${expect.length} match (${Object.entries(by).map(([k, n]) => `${k} ${n}${empty[k] ? ` [${empty[k]} empty]` : ''}`).join(', ')})`);
process.exitCode = wrong ? 1 : 0;
