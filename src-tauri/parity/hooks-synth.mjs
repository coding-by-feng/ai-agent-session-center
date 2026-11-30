// A synthetic hook corpus for what the scrubbed real one never holds: permission requests,
// questions and plans (single, tabbed, multi-select, oversized), parallel and subagent dialogs,
// compactions, the permission_prompt Notification guess, Codex and an unknown CLI, Edit-family
// tools and oversized inputs. Deterministic: `node hooks-synth.mjs > hooks-synth.jsonl`, then
// record its states from Node with hook-corpus.mjs like the real corpus.
let n = 0;
const out = [];
const base = (sid, tty, extra = {}) => ({
  session_id: sid, transcript_path: `/work/${sid}.jsonl`, cwd: `/work/${sid}`, claude_project_dir: `/work/${sid}`,
  tty_path: `/dev/ttys${tty}`, claude_pid: null, agent_terminal_id: null, permission_mode: 'default', ...extra,
});
const ev = (b, name, fields = {}) => out.push({ ...b, hook_event_name: name, hook_sent_at: 1796000000000 + n++ * 1000, ...fields });
const q = (question, options, extra = {}) => ({ question, header: 'H', options, ...extra });
const opts = (k) => Array.from({ length: k }, (_, i) => ({ label: `Option ${i + 1}`, description: `d${i}` }));
const big = (k) => 'y'.repeat(k);
const start = (b) => { ev(b, 'SessionStart', { source: 'startup', model: 'claude-x' }); ev(b, 'UserPromptSubmit', { prompt: 'please do the thing' }); };

let tty = 800;
const S = (name, extra) => { const b = base(`synth_${name}`, tty++, extra); start(b); return b; };

// 1. A question raised by PreToolUse, repeated by PermissionRequest (same id), answered.
let b = S('ask');
ev(b, 'PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'tu_ask1', tool_input: { questions: [q('Which?', opts(3))] } });
ev(b, 'PermissionRequest', { tool_name: 'AskUserQuestion', tool_use_id: 'tu_ask1', tool_input: { questions: [q('Which?', opts(3))] } });
ev(b, 'PostToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'tu_ask1' });
// 2. A plan with no call ids: the same input is the same call; a PostToolUse with no id ends it.
b = S('plan');
ev(b, 'PreToolUse', { tool_name: 'ExitPlanMode', tool_input: { plan: 'step 1' } });
ev(b, 'PermissionRequest', { tool_name: 'ExitPlanMode', tool_input: { plan: 'step 1' } });
ev(b, 'PermissionRequest', { tool_name: 'ExitPlanMode', tool_input: { plan: 'step 2' } });
ev(b, 'PostToolUse', { tool_name: 'ExitPlanMode' });
ev(b, 'Stop', {});
// 3. Bash permission with suggestions, then a failure ends it; Edit without suggestions.
b = S('bash');
ev(b, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'tu_b1', tool_input: { command: 'rm -rf build' } });
ev(b, 'PermissionRequest', { tool_name: 'Bash', tool_use_id: 'tu_b1', tool_input: { command: 'rm -rf build' }, permission_suggestions: [{ type: 'addRules' }] });
ev(b, 'PostToolUseFailure', { tool_name: 'Bash', tool_use_id: 'tu_b1', error: 'denied' });
ev(b, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'tu_e1', tool_input: { file_path: '/work/a.ts', old_string: 'a', new_string: 'b' } });
ev(b, 'PermissionRequest', { tool_name: 'Edit', tool_use_id: 'tu_e1', tool_input: { file_path: '/work/a.ts', old_string: 'a', new_string: 'b' }, permission_suggestions: [] });
ev(b, 'PostToolUse', { tool_name: 'Edit', tool_use_id: 'tu_other' });
ev(b, 'PostToolUse', { tool_name: 'Edit', tool_use_id: 'tu_e1' });
// 4. Parallel requests: the second is ambiguous; ending the first leaves the second.
b = S('parallel');
ev(b, 'PermissionRequest', { tool_name: 'Write', tool_use_id: 'tu_w1', tool_input: { file_path: '/work/x', content: 'x' } });
ev(b, 'PermissionRequest', { tool_name: 'Write', tool_use_id: 'tu_w2', tool_input: { file_path: '/work/y', content: 'y' } });
ev(b, 'PostToolUse', { tool_name: 'Write', tool_use_id: 'tu_w1' });
ev(b, 'PostToolUse', { tool_name: 'Write', tool_use_id: 'tu_w2' });
// 5. A subagent's dialog outlives the main agent's Stop and next prompt; its own next call ends it.
b = S('subagent');
const sub = { claude_agent_id: 'agent_s1', claude_agent_type: 'general-purpose' };
ev(b, 'SubagentStart', { ...sub, agent_id: 'agent_s1', agent_type: 'general-purpose' });
ev(b, 'PermissionRequest', { ...sub, tool_name: 'Bash', tool_use_id: 'tu_s1', tool_input: { command: 'ls' } });
ev(b, 'Stop', {});
ev(b, 'UserPromptSubmit', { prompt: 'next' });
ev(b, 'PreToolUse', { ...sub, tool_name: 'Bash', tool_use_id: 'tu_s1', tool_input: { command: 'ls' } });
ev(b, 'PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'tu_main', tool_input: { questions: [q('Main?', opts(2))] } });
ev(b, 'PreToolUse', { ...sub, tool_name: 'Read', tool_use_id: 'tu_s2', tool_input: { file_path: '/work/r' } });
ev(b, 'PermissionRequest', { ...sub, tool_name: 'Bash', tool_use_id: 'tu_s3', tool_input: { command: 'pwd' } });
ev(b, 'SubagentStop', { ...sub, agent_id: null, agent_type: null });
// 6. A compaction (someone else's SessionStart) leaves an open question; a real SessionStart clears it.
b = S('compact');
ev(b, 'PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'tu_c1', tool_input: { question: 'Old style?', options: ['yes', 'no'] } });
ev(b, 'SessionStart', { source: 'compact' });
ev(b, 'PreCompact', { trigger: 'auto' });
ev(b, 'SessionStart', { source: 'resume' });
// 7. The Notification guess, then the real request replaces nothing (guess kept? Node decides).
b = S('notify');
ev(b, 'PreToolUse', { tool_name: 'WebFetch', tool_use_id: 'tu_n1', tool_input: { url: 'https://example.test' } });
ev(b, 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use WebFetch' });
ev(b, 'PermissionRequest', { tool_name: 'WebFetch', tool_use_id: 'tu_n1', tool_input: { url: 'https://example.test' } });
ev(b, 'Notification', { notification_type: 'idle_prompt', message: 'waiting' });
ev(b, 'PostToolUse', { tool_name: 'WebFetch', tool_use_id: 'tu_n1' });
// 8. Codex raises requests; an unknown CLI raises none but still clears.
b = S('codex', { cli_source: 'codex' });
ev(b, 'PermissionRequest', { cli_source: 'codex', tool_name: 'exec_command', tool_use_id: 'tu_x1', tool_input: { cmd: ['ls'] } });
ev(b, 'PostToolUse', { cli_source: 'codex', tool_name: 'exec_command', tool_use_id: 'tu_x1' });
b = S('other', { cli_source: 'gemini' });
ev(b, 'PermissionRequest', { cli_source: 'gemini', tool_name: 'Bash', tool_use_id: 'tu_o1', tool_input: { command: 'ls' } });
ev(b, 'Stop', { cli_source: 'gemini' });
// 9. Question shapes: tabbed, multi-select alone, too many options, string options, bad option.
b = S('shapes');
const shapes = [
  { questions: [q('A?', opts(2)), q('B?', opts(4), { multiSelect: true })] },
  { questions: [q('Multi?', opts(3), { multiSelect: true })] },
  { questions: [q('Ten?', opts(10))] },
  { questions: [q('Str?', ['a', 'b', 'c'])] },
  { questions: [q('Bad?', [{ label: '' }, { label: 'ok' }])] },
  { questions: [q('', opts(2)), q('Second?', opts(2))] },
  { questions: [1, 2, 3, 4, 5].map((i) => q(`Q${i}?`, opts(2))) },
  { questions: [q(big(1200), [{ label: big(250), description: big(1100) }, { label: 'x', description: '' }])] },
  'not an object',
];
shapes.forEach((input, i) => {
  ev(b, 'PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: `tu_q${i}`, tool_input: input });
  ev(b, 'PostToolUse', { tool_name: 'AskUserQuestion', tool_use_id: `tu_q${i}` });
});
// 10. Oversized inputs: a long command, a long edit, a JSON with no long string, and a long tool name.
b = S('sizes');
const sized = [
  ['Bash', { command: big(70_000) }],
  ['Edit', { file_path: '/work/f', old_string: big(40_000), new_string: big(40_000) }],
  ['WebFetch', { url: big(9_000) }],
  ['WebFetch', { parts: Array.from({ length: 3000 }, (_, i) => i) }],
  ['MultiEdit', { edits: [{ old_string: 'é'.repeat(20_000), new_string: '中'.repeat(20_000) }] }],
  [big(250), { a: 1 }],
];
sized.forEach(([tool, input], i) => {
  ev(b, 'PermissionRequest', { tool_name: tool, tool_use_id: `tu_z${i}`, tool_input: input });
  ev(b, 'PostToolUse', { tool_name: tool, tool_use_id: `tu_z${i}` });
});
ev(b, 'PermissionRequest', { tool_name: 'Bash' });
ev(b, 'UserPromptSubmit', { prompt: 'go on' });
ev(b, 'PermissionRequest', { tool_name: 'Bash', tool_use_id: 'tu_y', tool_input: { command: 'ls' } });
ev(b, 'SessionEnd', { reason: 'other' });
process.stdout.write(out.map((e) => JSON.stringify(e)).join('\n') + '\n');
