// Terminal-launched sessions, live, against one server ($BASE): each scenario starts a dashboard
// terminal running the scratch server's fake `claude` (it prints PARITY-STUB-CLAUDE and sends real
// hooks), types prompts over the WebSocket, and prints the session list once it settles, with ids
// and times labelled by first appearance. Run it on plain Node for the ground truth and on the
// front door to compare. Refuses to go on when the fake's marker never shows (a real CLI ran).
import WebSocket from 'ws';
import { execFileSync, spawn as spawnChild } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const { BASE, WORK_DIR } = process.env;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const post = (path, body) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const ws = new WebSocket(`${BASE.replace('http', 'ws')}/?clientId=parity-harness&label=parity`);
const out = new Map();
const updates = new Map();
const starts = [];
const removed = [], teams = [], heard = [];
ws.on('message', (raw) => {
  const m = JSON.parse(String(raw));
  if (m.type === 'session_removed') removed.push(m.sessionId);
  if (m.type === 'team_update') teams.push(m.team);
  if (m.type === 'session_update' && m.session) {
    const id = m.session.sessionId;
    const seen = updates.get(id) ?? { replaced: null, last: null };
    heard.push(id); updates.set(id, { replaced: m.session.replacesId ?? seen.replaced, last: { status: m.session.status, title: m.session.title, terminalId: m.session.terminalId, promptCount: (m.session.promptHistory ?? []).length } });
  }
    if (m.type === 'terminal_output') out.set(m.terminalId, (out.get(m.terminalId) ?? '') + Buffer.from(m.data ?? '', 'base64').toString('utf8'));
});
await new Promise((ok, fail) => { ws.once('open', ok); ws.once('error', fail); });
const until = async (what, test, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return; await sleep(100); } throw new Error(`timed out: ${what}`); };
const sessions = async () => (await fetch(`${BASE}/api/sessions`)).json();
const type = (terminalId, text) => ws.send(JSON.stringify({ type: 'terminal_input', terminalId, data: `${text}\r` }));
const start = async (body) => {
  const r = await post('/api/terminals', { workingDir: WORK_DIR, command: 'claude', ...body });
  if (r.status !== 200) throw new Error(`terminal ${r.status} ${JSON.stringify(r.body)}`);
  const id = r.body.terminalId;
  ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: id }));
  starts.push(id);
  await until(`fake claude in ${id}`, () => (out.get(id) ?? '').includes('PARITY-STUB-CLAUDE')).catch((e) => { console.log(JSON.stringify((out.get(id) ?? '').slice(-600))); throw e; });
  return id;
};
// Labels by first appearance. A time within 5 ms of a labelled one shares its label: Node reads the
// clock more than once in one handler, so one event's stamps can differ by a millisecond.
const label = (text) => { const m = new Map(); const times = []; return text.replace(/\b(?:term-\d+-[a-z0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|1[0-9]{12}|\/dev\/ttys\d+|\d{3,6}(?=,"))\b/g, (t) => { if (/^1[0-9]{12}$/.test(t)) { const near = times.find(([v]) => Math.abs(v - Number(t)) <= 5); if (near) return near[1]; } if (!m.has(t)) { m.set(t, `<${m.size + 1}>`); if (/^1[0-9]{12}$/.test(t)) times.push([Number(t), m.get(t)]); } return m.get(t); })
  // An id cut to 8 characters takes its own id's label.
  .replace(/Resumed from ([0-9a-f]{8}|term-\d+)/g, (all, head) => `Resumed from ${[...m].find(([k]) => k.startsWith(head))?.[1] ?? '<old>'}`); };
const a = await start({ sessionTitle: 'Alpha', effortLevel: 'ultracode', remoteControlName: 'alpha-rc' });
await until('Alpha linked', async () => Object.values(await sessions()).some((s) => s.terminalId === a && s.status !== 'connecting'));
// ultracode and remote control are typed once Claude Code shows (2.5 s, then 800 ms apart): wait for both.
const prompts = async (id) => Object.values(await sessions()).find((s) => s.terminalId === id)?.promptHistory?.map((p) => p.text) ?? [];
await until('Alpha typed after start', async () => (await prompts(a)).includes('/remote-control alpha-rc'), 10000).catch((e) => console.log(String(e)));
console.log(`typed after start: ${JSON.stringify(await prompts(a))}`);
await until('Alpha settled', async () => Object.values(await sessions()).some((s) => s.terminalId === a && s.status === 'waiting'));
type(a, 'first prompt');
// Alpha was already waiting after the after-start commands: wait for this prompt's own answer.
await until('Alpha answered', async () => Object.values(await sessions()).some((s) => s.terminalId === a && s.status === 'waiting' && s.currentPrompt === 'first prompt' && (s.responseLog ?? []).some((r) => /first prompt/.test(r.text ?? ''))));
const dedup = await post('/api/terminals', { workingDir: WORK_DIR, command: 'claude' });
console.log(label(`dedup: ${dedup.status} ${JSON.stringify(dedup.body)}`));
const b = await start({ forceNew: true, model: 'claude-opus-4-8', effortLevel: 'high', permissionMode: 'bypassPermissions' });
type(b, 'second card');
await until('Beta answered', async () => Object.values(await sessions()).some((s) => s.terminalId === b && s.status === 'waiting'));
type(a, '/exit');
await until('Alpha ended', async () => Object.values(await sessions()).some((s) => s.terminalId === a && s.status === 'ended') || !Object.values(await sessions()).some((s) => s.terminalId === a), 8000).catch((e) => console.log(String(e)));
await sleep(500);
// Resume the ended card, as a restart does: the fake keeps the resumed id (claude --resume <id>).
const alphaId = Object.values(await sessions()).find((s) => s.title === 'Alpha')?.sessionId;
if (process.env.RESUME !== '0' && alphaId) {
  const r = await start({ sessionTitle: 'Alpha', resumeSessionId: alphaId, originalSessionId: alphaId, model: 'sonnet', effortLevel: 'ultracode', remoteControlName: 'r-rc', permissionMode: 'full_auto' });
  // The ended card itself comes back (the new terminal's placeholder stays), so its own state is what to wait for.
  const back = async (text) => { const s = (await sessions())[alphaId]; return s?.status === 'waiting' && s.promptHistory.some((p) => p.text === text); };
  await until('resumed card linked', () => back('/effort ultracode'), 8000).catch((e) => console.log(String(e)));
  type(r, 'after resume');
  await until('resumed answered', () => back('after resume'), 8000).catch((e) => console.log(String(e)));
}
// A workspace restore's raw line (command '' + startupCommand): typed as saved, named, never given the
// request's model or effort; then one without a title, which takes an auto name it never types (the next
// plain launch's #n shows it), and a startup request that dedups onto a live `claude` card.
if (process.env.STARTUP !== '0') {
  const g = await start({ command: '', startupCommand: "claude --model 'opus[1m]' --permission-mode plan", sessionTitle: 'Gamma', originalSessionId: 'gamma-orig', model: 'sonnet', effortLevel: 'ultracode' });
  await until('Gamma linked', async () => Object.values(await sessions()).some((s) => s.terminalId === g && s.status !== 'connecting'), 8000).catch((e) => console.log(String(e)));
  await sleep(300);
  const u = await start({ command: '', startupCommand: 'claude --continue', forceNew: true });
  // Its first hook must land before the next launch: a hook within 5 ms of a card's creation shares its time label.
  await until('untitled startup linked', async () => Object.values(await sessions()).some((s) => s.terminalId === u && s.status !== 'connecting'), 8000).catch((e) => console.log(String(e)));
  await sleep(300);
  await start({ forceNew: true });
  // Claude's folder-trust question is answered with Enter.
  await sleep(300);
  const t = await start({ command: '', startupCommand: 'claude --parity-trust', sessionTitle: 'Trusty', forceNew: true });
  await until('trust answered', () => (out.get(t) ?? '').includes('PARITY-TRUSTED'), 8000).catch((e) => console.log(String(e)));
  await until('Trusty linked', async () => Object.values(await sessions()).some((s) => s.terminalId === t && s.status !== 'connecting'), 8000).catch((e) => console.log(String(e)));
  await sleep(300);
  const probe = await post('/api/terminals', { workingDir: WORK_DIR, command: '', startupCommand: 'claude --continue' });
  console.log(label(`startup dedup: ${probe.status} ${JSON.stringify(probe.body)}`));
}
// tmux: a new session wrapping the launch (named after the time, so masked), an attach to an existing
// one (nothing reports from it, so its card leaves connecting at its timeout), a name the schema refuses.
if (process.env.TMUX_CASES !== '0') {
  await sleep(300);
  const tm = await start({ useTmux: true, sessionTitle: 'Tee', forceNew: true });
  await until('tmux card linked', async () => Object.values(await sessions()).some((s) => s.terminalId === tm && s.status !== 'connecting'), 8000).catch((e) => console.log(String(e)));
  await sleep(300);
  const at = await post('/api/terminals', { workingDir: WORK_DIR, command: 'claude', tmuxSession: 'work.1', sessionTitle: 'Att', forceNew: true });
  ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: at.body.terminalId }));
  await until('tmux attach typed', () => (out.get(at.body.terminalId) ?? '').includes('PARITY-TMUX attach'), 8000).catch((e) => console.log(String(e)));
  const bad = await post('/api/terminals', { workingDir: WORK_DIR, command: 'claude', tmuxSession: 'bad name', forceNew: true });
  const tmuxLine = (id) => ((out.get(id) ?? '').match(/PARITY-TMUX [^\r\n]*/)?.[0] ?? '').replace(/claude-[0-9a-z]+/, 'claude-<t>');
  console.log(label(`tmux: ${tmuxLine(tm)} | ${tmuxLine(at.body.terminalId)} | bad name ${bad.status} ${JSON.stringify(bad.body)}`));
  await sleep(300);
}
// Matching beyond a launch's own first hook, each in its own folder: a second `claude` started in a
// card's shell (1b), a lost SessionStart (4.5: the prompt adopts the card), hooks that name no terminal
// (2: the folder's waiting launch; the next ones match by id).
if (process.env.MATCH !== '0') {
  const dir = (n) => { mkdirSync(`${WORK_DIR}/${n}`, { recursive: true }); return `${WORK_DIR}/${n}`; };
  const answered = (id, text) => until(`${text} answered`, async () => Object.values(await sessions()).some((s) => s.terminalId === id && s.status === 'waiting' && s.currentPrompt === text), 8000).catch((e) => console.log(String(e)));
  const again = await start({ workingDir: dir('m1'), sessionTitle: 'Again' });
  await until('Again linked', async () => Object.values(await sessions()).some((s) => s.terminalId === again && s.status !== 'connecting'), 8000).catch((e) => console.log(String(e)));
  await sleep(300);
  type(again, 'before'); await answered(again, 'before'); await sleep(300);
  type(again, '/exit');
  await until('Again ended', async () => Object.values(await sessions()).some((s) => s.terminalId === again && s.status === 'ended'), 8000).catch((e) => console.log(String(e)));
  await sleep(300);
  type(again, 'claude');
  await until('Again back', async () => Object.values(await sessions()).some((s) => s.terminalId === again && s.status === 'idle'), 8000).catch((e) => console.log(String(e)));
  await sleep(300);
  type(again, 'after'); await answered(again, 'after'); await sleep(300);
  for (const [n, flag] of [['m2', '--parity-nostart'], ['m3', '--parity-noterm']]) {
    const id = await start({ workingDir: dir(n), command: '', startupCommand: `claude ${flag}`, sessionTitle: n });
    await sleep(1000);
    type(id, `to ${n}`); await answered(id, `to ${n}`); await sleep(300);
  }
  // Two launches waiting in one folder, no terminal named: the first hook takes the older one's link
  // (2), where the folder scan (3) would take the newer card.
  const pair = [];
  for (const [n, hold] of [['older', 3], ['newer', 6]]) {
    pair.push(await start({ workingDir: dir('m4'), command: '', startupCommand: `claude --parity-noterm --parity-hold ${hold}`, sessionTitle: n, forceNew: true }));
    await sleep(300);
  }
  for (const id of pair) { await until('pair linked', async () => Object.values(await sessions()).some((s) => s.terminalId === id && s.status !== 'connecting'), 12000).catch((e) => console.log(String(e))); }
  await sleep(300);
  for (const [i, id] of pair.entries()) { type(id, `pair ${i}`); await answered(id, `pair ${i}`); await sleep(300); }
  // A terminal that went away unclaimed leaves no link: the next launch's hook binds its own card.
  const gone = await start({ workingDir: dir('m5'), command: '', startupCommand: 'claude --parity-nostart', sessionTitle: 'gone' });
  ws.send(JSON.stringify({ type: 'terminal_input', terminalId: gone, data: '\x03' }));
  await sleep(500);
  type(gone, 'exit');
  await until('gone closed', async () => Object.values(await sessions()).some((s) => s.sessionId === gone && s.terminalId === null), 8000).catch((e) => console.log(String(e)));
  const next = await start({ workingDir: dir('m5'), command: '', startupCommand: 'claude --parity-noterm', sessionTitle: 'next', forceNew: true });
  await until('next linked', async () => Object.values(await sessions()).some((s) => s.terminalId === next && s.status !== 'connecting'), 8000).catch((e) => console.log(String(e)));
  await sleep(300);
  // The share default on: a launch and a card first seen by its hooks are both shared. The second
  // is then re-keyed while its own terminal is gone, and takes over the folder's connecting card.
  const share = (on) => fetch(`${BASE}/api/sharing-default`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shareNewSessions: on }) }).then(async (r) => `${r.status} ${JSON.stringify(await r.json())}`);
  const hook = (body) => post('/api/hooks', { tty_path: '/dev/ttys999', cwd: `${WORK_DIR}/m6`, claude_pid: null, cli_source: 'claude', ...body });
  console.log(`share ${await share(true)} bad ${await share('x')}`);
  await hook({ session_id: 'abs-1', hook_event_name: 'SessionStart', source: 'startup', agent_terminal_id: 'term-lost' });
  await sleep(300);
  const orphan = await start({ workingDir: dir('m6'), command: '', startupCommand: 'claude --parity-nostart', sessionTitle: 'orphan', forceNew: true });
  await share(false);
  await sleep(300);
  await hook({ session_id: 'abs-2', hook_event_name: 'SessionStart', source: 'resume', agent_terminal_id: 'term-lost' });
  await sleep(600);
  // A subagent session that names its parent joins its team.
  await hook({ session_id: 'kid-1', hook_event_name: 'SessionStart', source: 'startup', cwd: dir('m7'), agent_terminal_id: 'term-kid' });
  await sleep(300);
  await hook({ session_id: 'kid-1', hook_event_name: 'SessionStart', source: 'startup', cwd: `${dir('m7')}`, agent_terminal_id: 'term-kid', parent_session_id: 'abs-2', agent_type: 'reviewer', agent_name: 'ann' });
  await sleep(600);
  const six = await sessions();
  console.log(label(`absorb: ${Object.values(six).filter((s) => /\/m6$/.test(s.projectPath)).map((s) => `${s.sessionId} ${s.terminalId} ${s.status} shared ${s.remoteVisible}`).join(' | ')} took the orphan's terminal ${six['abs-2']?.terminalId === orphan} | removed ${removed.length} orphan ${removed.includes(orphan)} | teams ${JSON.stringify(teams)} kid ${six['kid-1']?.teamRole} shared ${six['kid-1']?.remoteVisible}`));
  const cards = Object.values(await sessions()).filter((s) => /\/m\d$/.test(s.projectPath));
  console.log(`matching: ${cards.map((s) => `${s.projectName} ${s.title} ${s.status} ${s.promptHistory.map((p) => p.text)} archived ${(s.previousSessions ?? []).length}`).join(' | ')}`);
}
// A workspace restore of six (restoreBatch): four lines are typed at once, the card a device opens
// goes next, the last waits for a slot (R<n>'s fake holds its first hook 5+n s: slots stay taken, and
// the cards report one by one, so their order is fixed).
if (process.env.BATCH !== '0') {
  const typed = () => { try { return readFileSync(`${WORK_DIR}/.parity-launches`, 'utf8').split('\n').map((l) => l.match(/\[--parity-hold\]\[\d+\]\[-n\]\[(R\d)\]/)?.[1]).filter(Boolean).sort(); } catch { return []; } };
  await sleep(500); // the last launch's first hook lands before the batch's cards are made
  const batch = [];
  for (let i = 1; i <= 6; i++) {
    const r = await post('/api/terminals', { workingDir: WORK_DIR, command: '', startupCommand: `claude --parity-hold ${5 + i}`, sessionTitle: `R${i}`, forceNew: true, restoreBatch: true });
    batch.push(r.body.terminalId);
    await sleep(30); // cards made under 5 ms apart would share a time label on one side only
  }
  await sleep(4000);
  const first = typed();
  ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: batch[5] }));
  await sleep(1500);
  const opened = typed();
  // R1 reports near 8 s, freeing its slot for R5; a slot that only timed out would free near 21 s.
  await sleep(6500);
  const freed = typed();
  await until('restore batch linked', async () => (await sessions().then((l) => batch.every((id) => Object.values(l).some((s) => s.terminalId === id && s.status !== 'connecting')))), 30000).catch((e) => console.log(String(e)));
  console.log(`restore batch typed at 4 s: ${first.join(',')} | after opening R6: ${opened.join(',')} | at 12 s: ${freed.join(',')} | at the end: ${typed().join(',')}`);
}
// The setters on live cards: accepted and refused bodies, by the card's id and by its old terminal id.
if (process.env.SETTERS !== '0' && process.env.BATCH !== '0') {
  const call = (method, path, body) => fetch(`${BASE}${path}`, { method, headers: { 'content-type': 'application/json', 'x-aasc-client-id': 'parity-harness' }, body: typeof body === 'string' ? body : JSON.stringify(body) }).then(async (r) => `${r.status} ${r.status === 200 || r.status === 409 ? JSON.stringify(await r.json()) : ''}`);
  const all = Object.values(await sessions());
  const [g1, g2, g3, g4, g5, g6] = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'].map((t) => all.find((s) => s.title === t));
  const KEYS = ['title', 'remark', 'pinned', 'pinOrder', 'aiPopupEnabled', 'hookLevel', 'remoteVisible', 'accentColor', 'characterModel', 'alertLevel', 'muted', 'alerted'];
  const told = [];
  const put = async (s, action, body, old = false) => {
    heard.length = 0;
    const said = await call('PUT', `/api/sessions/${old ? s.terminalId : s.sessionId}/${action}`, body);
    await sleep(330); // an update, if any, has been heard, and times stay apart
    const now = (await sessions())[s.sessionId];
    told.push(`${s.title} ${action} ${typeof body === 'string' ? body : JSON.stringify(body)}${old ? ' (old id)' : ''} -> ${said} | heard ${heard.filter((i) => i === s.sessionId).length} | ${JSON.stringify(Object.fromEntries(KEYS.filter((k) => k in now).map((k) => [k, now[k]])))}`);
  };
  for (const [action, ok, bad] of [['remark', { remark: 'half done' }, { remark: 'x'.repeat(201) }], ['accent-color', { color: '#0ff' }, { color: '' }], ['character-model', { model: 'Robot2' }, {}], ['pinned', { pinned: true }, { pinned: 1 }], ['ai-popup', { aiPopupEnabled: false }, '{bad'], ['hook-level', { hookLevel: 'lite' }, { hookLevel: 'full' }], ['remote-visible', { remoteVisible: true }, '5'], ['alert-level', { level: 'urgent' }, { level: 'max' }], ['muted', { muted: true }, { muted: 'yes' }], ['alerted', { alerted: true }, []]]) {
    await put(g6, action, bad); await put(g5, action, ok, true); await put(g6, action, ok);
  }
  await put(g6, 'remark', { remark: '' }); await put(g6, 'title', { title: 'x'.repeat(501) }); await put(g5, 'title', { title: 'not this' }, true); await put(g6, 'title', { title: 'R6 renamed' }); await put(g6, 'title', { title: 'R6' });
  await put(g6, 'hook-level', { hookLevel: null }); await put(g6, 'alert-level', { level: null }); await put(g6, 'muted', { muted: false });
  for (const body of [{ level: 'silent' }, { level: 'loud' }]) { await put(g4, 'alert-level', body); await put(g4, 'muted', { muted: false }); await put(g4, 'alert-level', body); await put(g4, 'alerted', { alerted: false }); }
  // A room's level is what a switch falls back to; the room names the card by its old terminal id.
  await call('POST', '/api/workspace/restore-claim', {});
  told.push(await call('PUT', '/api/rooms', { rooms: [{ id: 'q', name: 'Quiet', sessionIds: [g3.terminalId], collapsed: false, createdAt: 1, alertLevel: 'silent' }] }).then((r) => r.slice(0, 3)));
  await put(g3, 'muted', { muted: true }); await put(g3, 'muted', { muted: false });
  await put(g1, 'pinned', { pinned: true }); await put(g2, 'pinned', { pinned: true });
  heard.length = 0;
  told.push(await call('PUT', '/api/pinned-order', { sessionIds: [g2.sessionId, 'nobody', g6.sessionId] }), await call('PUT', '/api/pinned-order', { sessionIds: [] }), `${await call('POST', '/api/sessions/share-all', {})}`);
  await sleep(330);
  const after = await sessions();
  told.push(`pins ${[g1, g2, g6].map((s) => after[s.sessionId].pinOrder)} shared ${Object.values(after).every((s) => s.status === 'ended' || s.remoteVisible === true)} heard ${[...new Set(heard)].length}`);
  await put(g1, 'pinned', { pinned: false }); await put(g2, 'pinned', { pinned: false });
  console.log(label(`setters:\n  ${told.join('\n  ')}`));
}
// Closing cards: kill (asked for by its old terminal id), delete, close a terminal, write, output, prefill.
if (process.env.CLOSE !== '0' && process.env.BATCH !== '0') {
  const call = (method, path, body) => fetch(`${BASE}${path}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => `${r.status} ${JSON.stringify(await r.json().catch(() => null))}`.replace(/"(pid|killedPid)":\d+/g, '"$1":<pid>'));
  const byTitle = async (t) => Object.values(await sessions()).find((s) => s.title === t);
  await call('PUT', `/api/sessions/${(await byTitle('R1')).sessionId}/pinned`, { pinned: true });
  const r1 = await byTitle('R1'), r2 = await byTitle('R2'), r3 = await byTitle('R3'), r4 = await byTitle('R4'), r5 = await byTitle('R5');
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  removed.length = 0;
  const said = [];
  said.push(await call('POST', `/api/sessions/${r1.sessionId}/kill`, { confirm: false }), await call('POST', '/api/sessions/nobody/kill', { confirm: true }));
  said.push(`agent alive ${alive(r1.cachedPid)}`, await call('POST', `/api/sessions/${r1.terminalId}/kill`, { confirm: true }), `agent alive ${alive(r1.cachedPid)}`);
  await sleep(300);
  said.push(await call('POST', `/api/sessions/${r1.sessionId}/kill`, { confirm: true }));
  await sleep(300);
  said.push(await call('DELETE', `/api/sessions/${r2.terminalId}`), await call('DELETE', `/api/sessions/${r2.sessionId}`), '');
  await sleep(300);
  said.push(`removed ${JSON.stringify(removed)}`);
  said.push(await call('DELETE', `/api/terminals/${r3.terminalId}`), await call('GET', `/api/terminals/${r3.terminalId}/output`), await call('POST', `/api/terminals/${r3.terminalId}/write`, { data: 'x' }));
  // Its agent is gone with its terminal: Node's process monitor (not ported) would end the card, so it goes now.
  await call('DELETE', `/api/sessions/${r3.sessionId}`);
  await sleep(300);
  said.push(await call('POST', `/api/terminals/${r4.terminalId}/write`, {}), await call('POST', `/api/terminals/${r4.terminalId}/write`, { data: '\x1b[Iwritten\x1b[?1;2c\r' }));
  await until('write answered', async () => (await byTitle('R4')).currentPrompt === 'written' && (await byTitle('R4')).status === 'waiting', 8000).catch((e) => console.log(String(e)));
  said.push(await call('POST', `/api/terminals/${r5.terminalId}/prefill-output`, { data: 5 }), await call('POST', `/api/terminals/${r5.terminalId}/prefill-output`, { data: Buffer.from('OLD SCREEN').toString('base64') }));
  const shown = Buffer.from(JSON.parse((await call('GET', `/api/terminals/${r5.terminalId}/output`)).slice(4)).output, 'base64').toString();
  said.push(JSON.stringify(shown.slice(0, 120)), `agents r2 ${alive(r2.cachedPid)} r3 ${alive(r3.cachedPid)}`);
  console.log(label(`closing:\n  ${said.join('\n  ')}`));
  await sleep(300);
}
// Relaunching cards: restart, reconnect and resume, on cards of its own.
const early = new Set();
if (process.env.RELAUNCH !== '0' && process.env.BATCH !== '0') {
  const call = (path, body, client) => fetch(`${BASE}/api/sessions/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(client ? { 'x-aasc-client-id': client } : {}) }, body: JSON.stringify(body ?? {}) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const told = [];
  process.on('exit', () => told.length && console.log(`unfinished:\n  ${told.join('\n  ')}`));
  const say = (what, r) => { told.push(`${what}: ${r.status} ${JSON.stringify(r.body)}`); return r; };
  const card = async (t) => { const all = Object.values(await sessions()); return all.find((s) => s.title === t) ?? all.find((s) => s.sessionId === t || s.terminalId === t); };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const watch = async (t, id) => { ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: id })); starts.push(id); await until(`${t} relaunched`, async () => { const c = await card(t); return c.terminalId === id && c.status !== 'connecting'; }, 12000).catch((e) => told.push(String(e))); await sleep(400); };
  const fresh = async (t, more = {}) => { const id = await start({ sessionTitle: t, forceNew: true, ...more }); await until(`${t} linked`, async () => (await card(t))?.status === 'idle', 8000).catch((e) => told.push(String(e))); await sleep(400); return { ...(await card(t)), terminalId: id }; };
  const exits = async (t) => { type((await card(t)).terminalId, '/exit'); await until(`${t} ended`, async () => (await card(t)).status === 'ended', 8000).catch((e) => told.push(String(e))); await sleep(500); };
  const yes = { confirm: true };
  const look = async (t) => { const c = await card(t); told.push(`${t} ${c.status} ended ${!!c.endedAt} prompts ${c.promptHistory.length} previous ${(c.previousSessions ?? []).length} pending ${c.pendingTool} events ${JSON.stringify(c.events.slice(-4).map((e) => [e.type, e.detail]))}`); return c; };
  const ask = async (t, text) => { type((await card(t)).terminalId, text); await until(`${t} ${text}`, async () => { const c = await card(t); return c.currentPrompt === text && c.status === 'waiting'; }, 8000).catch((e) => told.push(String(e))); await sleep(350); };
  // Restart, asked for by the old terminal id, of a card marked Automation.
  const r6 = await fresh('Rest'); await ask('Rest', 'before restart');
  say('no confirm', await call(`${r6.sessionId}/restart-terminal`, {}));
  say('bad id', await call('a.b/restart-terminal', yes)); say('unknown', await call('nobody/restart-terminal', yes));
  await fetch(`${BASE}/api/sessions/${r6.sessionId}/hook-level`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"hookLevel":"lite"}' });
  heard.length = 0;
  const pid = (await card('Rest')).cachedPid, old6 = r6.terminalId;
  const went = say('restart', await call(`${old6}/restart-terminal`, yes));
  told.push(`old agent alive ${alive(pid)} heard ${heard.filter((i) => i === r6.sessionId).length >= 2}`);
  await watch('Rest', went.body.terminalId); await look('Rest');
  told.push(`level ${(out.get(went.body.terminalId) ?? '').match(/PARITY-STUB-LEVEL (\S+)/)?.[1]}`);
  // A late hook of the stopped agent changes nothing; another session's, from the same old terminal, is not dropped by it.
  const hook = (session_id, agent_terminal_id, more = { hook_event_name: 'SessionEnd', reason: 'other' }) => fetch(`${BASE}/api/hooks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id, agent_terminal_id, ...more, cwd: WORK_DIR, tty_path: '/dev/ttys900' }) });
  await hook(r6.sessionId, old6); await sleep(400); await look('Rest');
  await hook(old6, old6); await sleep(400); await look('Rest');
  // Under the card's old id too, whatever the event: no second card, no prompt.
  await hook(old6, old6, { hook_event_name: 'SessionStart', source: 'startup' }); await hook(old6, old6, { hook_event_name: 'UserPromptSubmit', prompt: 'late' }); await sleep(400);
  told.push(`late: cards ${Object.values(await sessions()).filter((c) => c.title === 'Rest' || c.currentPrompt === 'late' || c.sessionId === old6).length}`); await look('Rest');
  await ask('Rest', 'after restart'); await look('Rest');
  // Two restarts at once, with a kill, a delete, a resume and a reconnect while the slow agent dies.
  const slow = await fresh('Slow', { command: '', startupCommand: 'claude --parity-slowdeath' });
  const first = call(`${slow.sessionId}/restart-terminal`, yes);
  await sleep(350);
  told.push(`while restarting: ${(await card('Slow')).status}, old agent alive ${alive(slow.cachedPid)}`);
  for (const [what, r] of [['restart', await call(`${slow.sessionId}/restart-terminal`, yes)], ['kill', await call(`${slow.terminalId}/kill`, yes)], ['delete', await fetch(`${BASE}/api/sessions/${slow.sessionId}`, { method: 'DELETE' }).then(async (d) => ({ status: d.status, body: await d.json() }))], ['resume', await call(`${slow.terminalId}/resume`)], ['reconnect', await call(`${slow.sessionId}/reconnect-terminal`)]]) say(`while restarting, ${what}`, r);
  const done = say('first restart', await first);
  told.push(`old agent alive ${alive(slow.cachedPid)} launches ${starts.length}`);
  if (done.body?.terminalId) await watch('Slow', done.body.terminalId);
  await look('Slow');
  // A kill under way refuses a restart. Not of a relaunched card: Node's kill stops the agent before its terminal, so the
  // shell of `claude --resume x || claude` starts the fallback and the killed card takes its session; Rust's does not.
  const dying = await fresh('Dying', { command: '', startupCommand: 'claude --parity-slowdeath' });
  const kill = call(`${dying.sessionId}/kill`, yes);
  await sleep(350);
  say('restart while being killed', await call(`${dying.sessionId}/restart-terminal`, yes));
  const killed = await kill; told.push(`kill ${killed.status} agent alive ${alive(dying.cachedPid)}`); await sleep(400);
  // Its agent exits and its terminal closes: two reconnects at once open one new terminal.
  const r3 = await fresh('Recon', { model: 'sonnet' });
  await ask('Recon', 'before it closed'); await exits('Recon');
  await fetch(`${BASE}/api/terminals/${r3.terminalId}`, { method: 'DELETE' }); await sleep(400);
  say('restart without a terminal', await call(`${r3.sessionId}/restart-terminal`, yes));
  const [back, joined] = await Promise.all([call(`${r3.terminalId}/reconnect-terminal`), call(`${r3.sessionId}/reconnect-terminal`)]);
  say('reconnect', back); say('reconnect at once', joined);
  await watch('Recon', back.body.terminalId); await look('Recon');
  say('resume of a running card', await call(`${(await card('Recon')).sessionId}/resume`));
  await ask('Recon', 'after reconnect');
  // Exits with its shell still open, so the resume is typed there; a central is refused.
  const r4 = await fresh('Res', { permissionMode: 'plan', effortLevel: 'ultracode' });
  const raised = async (n) => { await until(`Res raised ${n}`, async () => (await card('Res')).promptHistory.filter((p) => p.text === '/effort ultracode').length >= n && (await card('Res')).status === 'waiting', 8000).catch((e) => told.push(String(e))); await sleep(400); };
  await raised(1);
  await ask('Res', 'before exit'); await exits('Res');
  say('resume by a central', await call(`${r4.sessionId}/resume`, {}, 'mcp:x'));
  say('resume by the old id', await call(`${r4.terminalId}/resume`)); await look('Res');
  ws.send(JSON.stringify({ type: 'terminal_input', terminalId: r4.terminalId, data: 'left over' })); await sleep(300);
  const before = (out.get(r4.terminalId) ?? '').length;
  say('resume in place', await call(`${r4.sessionId}/resume`));
  await watch('Res', r4.terminalId); starts.pop();
  told.push(`typed in place ${JSON.stringify((out.get(r4.terminalId) ?? '').slice(before).match(/PARITY-STUB-ARGS ([^\r\n]*)/)?.[1] ?? null)}`);
  await raised(2); await look('Res'); await ask('Res', 'after resume');
  // Exits again and its terminal closes: a new terminal, the line tapped. The old id finds no card.
  await exits('Res');
  await fetch(`${BASE}/api/terminals/${r4.terminalId}`, { method: 'DELETE' }); await sleep(400);
  say('resume by the old id, no terminal', await call(`${r4.terminalId}/resume`));
  const newer = say('resume in a new terminal', await call(`${r4.sessionId}/resume`));
  await watch('Res', newer.body.terminalId); await raised(3); await look('Res');
  // An ended card whose shell is still open restarts too.
  await fresh('Over'); await exits('Over');
  const over = say('restart of an ended card', await call(`${(await card('Over')).sessionId}/restart-terminal`, yes));
  await watch('Over', over.body.terminalId); await look('Over');
  // Remote Control and ultracode come back after a restart, typed once Claude Code shows.
  const { terminalId: z } = await fresh('Zeta', { effortLevel: 'ultracode', remoteControlName: 'zeta-rc' });
  await until('Zeta typed', async () => (await prompts(z)).includes('/remote-control zeta-rc'), 10000).catch((e) => told.push(String(e)));
  await sleep(600);
  const zs = await card('Zeta');
  const zr = say('restart Zeta', await call(`${zs.sessionId}/restart-terminal`, yes));
  await watch('Zeta', zr.body.terminalId);
  await until('Zeta typed again', async () => (await prompts(zr.body.terminalId)).length >= 4, 10000).catch((e) => told.push(String(e)));
  await sleep(600);
  told.push(`Zeta typed ${JSON.stringify(await prompts(zr.body.terminalId))}`);
  // Copies: a fork by the card's old id (its hooks carry the origin's id), a clone, a fork of the fork; the origin stays as it was.
  // A phone-made name with shell text, a marked card (copies are not marked), ultracode typed again.
  const og = await fresh("Orig $(id) 'q'", { permissionMode: 'plan', model: 'sonnet', effortLevel: 'ultracode' });
  const saysUltra = async (t) => { await until(`${t} ultracode`, async () => { const c = await card(t); return c?.promptHistory.some((p) => p.text === '/effort ultracode') && c.status === 'waiting'; }, 12000).catch((e) => told.push(String(e))); await sleep(400); };
  await saysUltra("Orig $(id) 'q'"); await ask("Orig $(id) 'q'", 'in the origin');
  await fetch(`${BASE}/api/sessions/${og.sessionId}/hook-level`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"hookLevel":"lite"}' });
  let forked;
  for (const kind of ['fork', 'clone']) {
    say(`${kind} unknown`, await call(`nobody/${kind}`));
    const made = say(kind, await call(`${og.terminalId}/${kind}`));
    const t = `${kind === 'fork' ? 'Fork' : 'Clone'} of Orig $(id) 'q'`;
    const first = await card(t); told.push(`${kind} new: ${first.status} origin ${first.originSessionId === og.terminalId} fork ${first.isFork} model ${JSON.stringify(first.model)} effort ${first.effortLevel} level ${first.hookLevel} command ${first.sshCommand.replaceAll(og.sessionId, '<origin>')}`);
    // Its first prompt renames it (the copies' titles count as automatic), so it is found by its terminal from here on.
    const id = made.body.terminalId; if (kind === 'fork') forked = id; await watch(id, id); await saysUltra(id); await ask(id, `in the ${kind}`); await look(id); told.push(`${kind} title ${(await card(id)).title}`); await look("Orig $(id) 'q'");
    told.push(`level ${(out.get(made.body.terminalId) ?? '').match(/PARITY-STUB-LEVEL (\S+)/)?.[1]}`);
  }
  // A fork of the fork; then both agents exit: each ends its own card, the origin runs on.
  const f1 = await card(forked); told.push(`fork keeps its id ${f1.sessionId === forked}`);
  const again = say('fork of a fork', await call(`${f1.sessionId}/fork`));
  await watch(again.body.terminalId, again.body.terminalId); await look(again.body.terminalId);
  await exits(forked); await look(forked); await look("Orig $(id) 'q'");

  // AI popups: on an origin with no conversation on disk, then with one (written where its hooks say, in the scratch home only).
  const pop = await fresh('Pop', { permissionMode: 'plan', model: 'sonnet', effortLevel: 'high' }); await ask('Pop', 'in the origin');
  const spawn = async (body) => { const r = await fetch(`${BASE}/api/sessions/spawn-floating`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ originSessionId: pop.terminalId, mode: 'explain-native', selection: "it's $(id)\nline 2", nativeLanguage: '中文', learningLanguage: 'English', ...body }) }); return { status: r.status, body: await r.json() }; };
  say('popup of nobody', await spawn({ originSessionId: 'nobody' })); say('popup bad mode', await spawn({ mode: 'other' })); say('popup long model', await spawn({ model: 'x'.repeat(201) }));
  say('popup without text', await spawn({ selection: '' })); say('popup without an answer', await spawn({ mode: 'translate-answer' })); say('popup too large', await spawn({ mode: 'translate-file', fileContent: '标'.repeat(100000) }));
  const opened = async (what, body) => {
    const made = say(what, await spawn(body)); const id = made.body.terminalId; await watch(id, id);
    const c = await card(id); told.push(`${what}: ${c.title} fork ${c.isFork} floating ${c.isFloating} origin ${c.originSessionId === pop.terminalId} model ${c.model} effort ${c.effortLevel} line ${JSON.stringify(c.sshCommand.replaceAll(pop.sessionId, '<origin>'))}`);
    told.push(`${what} ran ${JSON.stringify((out.get(id) ?? '').match(/PARITY-STUB-ARGS ([^\r\n]*)/)?.[1]?.replaceAll(pop.sessionId, '<origin>') ?? null)}`); return id;
  };
  const p1 = await opened('popup fresh', { contextLine: ' a line ', filePath: 'x/y.ts' });
  const path = (await card('Pop')).transcriptPath;
  if (!path?.includes('/scratchpad/')) throw new Error(`transcript outside the scratch home: ${path}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"The answer\\nis it"}]}}\n{"type":"user","message":{"content":"next"}}\n');
  const p2 = await opened('popup forked', { mode: 'vocab-native' });
  await opened('popup of the answer', { mode: 'translate-answer' });
  await opened('popup not inheriting', { inheritContext: false, mode: 'translate-selection-learning', model: 'opus', effortLevel: 'low' });
  const p4 = await opened('popup of a popup', { spawnTerminalId: p2, mode: 'custom', customPrompt: ' Say   it\nin a very long way, please 😀😀 ', effortLevel: 'ultracode' });
  await until('popup ultracode', async () => (await card(p4)).promptHistory.some((x) => x.text === '/effort ultracode'), 12000).catch((e) => told.push(String(e))); await sleep(400);
  await look(p4); await look('Pop'); rmSync(path);
  // A second popup of the same card exits: only its own card ends.
  await exits(p1); await look(p1); await look('Pop');
  // An ops shell: plain, the card's, and gone from it when it closes.
  say('ops of nobody', await call('nobody/reconnect-ops-terminal')); say('ops by the old id', await call(`${pop.terminalId}/reconnect-ops-terminal`));
  const shell = say('ops', await call(`${pop.sessionId}/reconnect-ops-terminal`)).body.opsTerminalId;
  ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: shell })); await sleep(2500);
  told.push(`ops lines before typing ${(out.get(shell) ?? '').split('\n').length}`);
  type(shell, 'echo "ops-$((1+1)) $PWD"; echo "id-$AGENT_MANAGER_TERMINAL_ID"'); await sleep(900);
  const shown = out.get(shell) ?? ''; told.push(`ops runs ${shown.includes(`ops-2 ${WORK_DIR}`)} own id ${shown.includes(`id-${shell}`)} agent ${shown.includes('PARITY-STUB-ARGS')} card ${(await card('Pop')).opsTerminalId === shell} had ${(await card('Pop')).hadOpsTerminal}`);
  await fetch(`${BASE}/api/terminals/${shell}`, { method: 'DELETE' }); await sleep(500); told.push(`ops closed ${(await card('Pop')).opsTerminalId} ${(await card('Pop')).status}`);
  const last = say('ops again', await call(`${pop.sessionId}/reconnect-ops-terminal`)).body.opsTerminalId;
  const ended = await call(`${pop.sessionId}/kill`, yes); await sleep(600); told.push(`killed ${ended.status} ops alive ${(await fetch(`${BASE}/api/terminals/${last}/output`)).status}`);
  // Recap and summary (the stub answers `claude -p` with a checksum of what it was given and its arguments).
  const sum = await fresh('Sum'); const hdr = (extra = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...extra } });
  // Cards this old cross the 5 min waiting -> idle limit around the final dump: read now, then the two are one.
  for (const c of Object.values(await sessions())) { early.add(c.sessionId); told.push(`so far ${c.title}: ${c.status} ${c.animationState} ${c.emote}`); }
  const recapOf = async (t) => { const r = await fetch(`${BASE}/api/sessions/${t}/recap`, hdr()); return { status: r.status, body: await r.json() }; };
  const settled = async (what, t) => { await until(what, async () => (await card(t)).recap?.state && (await card(t)).recap.state !== 'running', 8000).catch((e) => told.push(String(e))); const r = (await card(t)).recap; told.push(`${what}: ${JSON.stringify({ ...r, at: typeof r?.at, promptAt: r?.promptAt === (await card(t)).promptHistory.at(-1)?.timestamp ? 'newest' : 'older' })}`); };
  say('recap of nobody', await recapOf('nobody')); say('recap with nothing typed', await recapOf(sum.sessionId));
  await ask('Sum', 'first thing 标题'); await ask('Sum', 'second thing');
  say('recap', await recapOf(sum.sessionId)); const at1 = (await card('Sum')).recap.at; await sleep(30); say('recap again while running', await recapOf(sum.sessionId)); told.push(`the second one starts nothing ${(await card('Sum')).recap.at === at1}`); told.push(`running ${JSON.stringify({ ...(await card('Sum')).recap, at: 0, promptAt: 0 })}`);
  await settled('recap made', 'Sum');
  await ask('Sum', 'PARITY-P-FAIL now'); say('recap failing', await recapOf(sum.sessionId)); told.push(`kept while running ${JSON.stringify({ ...(await card('Sum')).recap, at: 0, promptAt: 0 })}`); await settled('recap failed', 'Sum');
  const sum2 = await fresh('Sum2'); await ask('Sum2', 'PARITY-P-EMPTY'); const sum3 = await fresh('Sum3'); await ask('Sum3', 'third');
  say('recap two', await recapOf(sum2.sessionId)); await sleep(400); say('recap three', await recapOf(sum3.sessionId)); say('recap too many', await recapOf(sum.sessionId)); await settled('recap empty', 'Sum2'); await settled('recap three made', 'Sum3');
  const at3 = (await card('Sum3')).recap.at; const oldId = await recapOf(sum3.terminalId); await sleep(1800); told.push(`the old id leaves the card's recap ${(await card('Sum3')).recap.at === at3}`); told.push(`recap by the old id ${oldId.status} ${JSON.stringify(oldId.body)} ${(await card('Sum3')).recap.state}`);
  const summary = async (t, body, extra) => { const r = await fetch(`${BASE}/api/sessions/${t}/summarize`, { ...hdr(extra), body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  for (const [what, body, extra] of [['plain', { context: 'the transcript' }], ['template', { context: 'the transcript', promptTemplate: 'Do it' }], ['custom', { context: 'the transcript', promptTemplate: 'Do it', custom_prompt: 'Mine' }], ['central', { context: 'the transcript', promptTemplate: 'Do it', custom_prompt: 'Mine' }, { 'x-aasc-client-id': 'mcp:x' }], ['central plain', { context: 'the transcript', promptTemplate: 'Do it' }, { 'x-aasc-client-id': 'mcp:x' }], ['no context', {}], ['empty context', { context: '' }], ['long custom', { context: 'c', custom_prompt: 'x'.repeat(10001) }], ['failing', { context: 'PARITY-P-FAIL' }], ['empty', { context: 'PARITY-P-EMPTY' }]]) say(`summary ${what}`, await summary(sum2.sessionId, body, extra));
  const three = await Promise.all([0, 1, 2].map(async (n) => { await sleep(n * 100); return summary(sum2.sessionId, { context: 'at once' }); })); told.push(`three at once ${three.map((t) => `${t.status} ${JSON.stringify(t.body)}`).join(' | ')}`);
  const c2 = await card('Sum2'); told.push(`summary on card ${JSON.stringify(c2.summary)} archived ${c2.archived}`);
  say('summary by the old id', await summary(sum3.terminalId, { context: 'old' })); const c3 = await card('Sum3'); told.push(`old id: summary ${JSON.stringify(c3.summary ?? null)} archived ${c3.archived}`);
  // Bodies a web form can send (not JSON): nothing may start, type or end.
  const form = await fresh('Form');
  const plain = async (path, body, type) => { const before = (await (await fetch(`${BASE}/api/sessions`)).json()); const r = await fetch(`${BASE}/api/${path}`, { method: 'POST', headers: type ? { 'content-type': type } : {}, body: new Blob([JSON.stringify(body)]) }); const text = await r.text(); await sleep(700); const after = (await (await fetch(`${BASE}/api/sessions`)).json()); const n = (x) => Object.keys(x.sessions ?? x).length; told.push(`not JSON ${path.replaceAll(form.sessionId, '<form>').replaceAll(form.terminalId, '<formt>')} ${type}: ${r.status} ${text.startsWith('{') ? text.replaceAll(form.sessionId, '<form>') : 'html'} new cards ${n(after) - n(before)}`); };
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', '']) {
    await plain(`terminals/${form.terminalId}/write`, { data: 'typed by a form\r' }, type); await plain(`terminals/${form.terminalId}/prefill-output`, { output: 'eA==', data: 'eA==' }, type);
    await plain('terminals', { host: 'localhost', workingDir: WORK_DIR, command: 'claude', sessionTitle: 'Formed' }, type);
    await plain('sessions/spawn-floating', { originSessionId: form.sessionId, mode: 'explain-native', selection: 'x', nativeLanguage: 'a', learningLanguage: 'b' }, type);
    await plain(`sessions/${form.sessionId}/restart-terminal`, { confirm: true }, type); await plain(`sessions/${form.sessionId}/kill`, { confirm: true }, type);
    await plain(`sessions/${form.sessionId}/summarize`, { context: 'x' }, type);
  }
  await look('Form');
  // Answering a dialog in its terminal ends the wait once the spinner is back, within 2.5 s of the last key. Not: a key
  // that brings no spinner, or a terminal's own reply (here the cursor's place) under a spinner.
  const asked = {}; for (const [t, line] of [['Dspin', '/perm'], ['Dnoop', '/perm'], ['Dlong', '/perm'], ['Dlate', '/perm'], ['Dslow', '/perm'], ['Dmid', '/perm'], ['Dflash', '/perm'], ['Dreply', '/permspin']]) { asked[t] = await fresh(t); type(asked[t].terminalId, line); await sleep(400); }
  for (const t of Object.keys(asked)) await until(`${t} asks`, async () => (await card(t)).status === 'approval', 8000).catch((e) => told.push(String(e)));
  await sleep(1000);
  const key = (t, data) => ws.send(JSON.stringify({ type: 'terminal_input', terminalId: asked[t].terminalId, data }));
  const now1 = async (what, names) => { for (const t of names) { const c = await card(t); told.push(`${what} ${t}: ${c.status} ${c.animationState} ${c.approvalSource ?? null} ${c.pendingTool} ${JSON.stringify(c.waitingDetail ?? null)} ${c.pendingRequest?.kind ?? null} announced ${updates.get(asked[t].sessionId)?.last?.status}`); } };
  // A newer key drops the older one's checks: the older's, at 1.2 s, would see a spinner a second dialog then covers.
  { const at = (n) => `${asked.Dflash.projectPath}/.flash${n}`; for (const n of [1, 2]) rmSync(at(n), { force: true }); key('Dflash', '/flash\r'); await sleep(700); writeFileSync(at(1), ''); await sleep(400); key('Dflash', 'k'); await sleep(230); writeFileSync(at(2), ''); await sleep(2900); for (const n of [1, 2]) rmSync(at(n), { force: true }); } await now1('flash', ['Dflash']);
  key('Dspin', '/spin\r'); await sleep(300); key('Dnoop', '/noop\r'); await sleep(300); key('Dlong', '/long\r'); await sleep(300); key('Dreply', '\x1b[1;1R'); await sleep(300); key('Dslow', '/late\r'); await sleep(300); key('Dlate', '/late\r');
  // Only the last check, at 2.5 s, sees this one's spinner.
  key('Dmid', '/mid\r');
  await sleep(1500); await now1('early', ['Dspin', 'Dlong', 'Dreply', 'Dslow', 'Dlate', 'Dmid']); await sleep(400); key('Dlate', 'k');
  await sleep(4000); await now1('answered', Object.keys(asked));
  // The server's own timers: a prompt that still prints is a live turn, one that went silent is over; a tool call
  // with no answer becomes an approval unless the spinner shows; a dead agent's card is ended.
  const timed = {}; for (const [t, line] of [['Tbusy', '/busy'], ['Tquiet', '/quiet'], ['Task', '/ask'], ['Tspin', '/spinask'], ['Tbash', '/bash'], ['Tdie', '/die']]) { timed[t] = await fresh(t); type(timed[t].terminalId, line); await sleep(400); }
  const told2 = (t) => `${t} announced ${updates.get(timed[t].sessionId)?.last?.status}`;
  await sleep(10000); for (const t of ['Task', 'Tspin', 'Tbash']) { const c = await card(t); told.push(`timer ${t} ${c.status} ${c.approvalSource ?? null} ${JSON.stringify(c.waitingDetail)} ${c.pendingRequest?.kind ?? null} ${told2(t)}`); }
  type(timed.Task.terminalId, '/spin'); await sleep(12000); { const c = await card('Task'); told.push(`spinner undoes it: ${c.status} ${c.approvalSource ?? null} ${c.pendingTool} ${c.pendingRequest ?? null} ${told2('Task')}`); }
  await sleep(21000); for (const t of ['Tbusy', 'Tquiet', 'Tdie']) { const c = await card(t); told.push(`timer ${t} ${c.status} pid ${c.cachedPid === null ? 'none' : 'kept'} terminal ${c.terminalId === timed[t].terminalId} last ${c.lastTerminalId === timed[t].terminalId} historical ${c.isHistorical ?? null} last event ${JSON.stringify(c.events.at(-1)?.detail ?? null)} ${told2(t)} of its terminal ${updates.get(timed[t].sessionId)?.last?.terminalId === timed[t].terminalId}`); }
  await until('Tbusy over', async () => (await card('Tbusy')).status === 'waiting', 60000).catch((e) => told.push(String(e)));
  // The scan for agents nobody tracks: one becomes a card and ends with its process, the infrastructure and headless
  // ones and one mid-launch in a connecting card's folder do not; an agent in a dashboard terminal first looks external
  // (its parent unknown), then is bound to its own card and the stray card goes.
  if (process.env.PARITY_PROCS) {
    const dir = (n) => { mkdirSync(`${WORK_DIR}/${n}`, { recursive: true }); return `${WORK_DIR}/${n}`; };
    const mark = `parityown`;
    const own = await start({ workingDir: dir('m8'), command: '', startupCommand: `claude --parity-nostart ${mark}`, sessionTitle: 'Xown', forceNew: true });
    await sleep(1500);
    const ps = (what, p) => execFileSync('/bin/ps', ['-o', `${what}=`, '-p', String(p)]).toString().trim();
    const inside = execFileSync('/usr/bin/pgrep', ['-f', `/claude .*${mark}`]).toString().trim().split('\n').map(Number)[0];
    const kids = ['one', 'slash', 'mid', 'infra', 'headless', 'notty', 'nocwd'].map(() => spawnChild('/bin/sleep', ['600'], { stdio: 'ignore' }));
    process.on('exit', () => { kids.forEach((k) => k.kill()); rmSync(process.env.PARITY_PROCS, { force: true }); });
    const name = new Map([[inside, 'OWN'], ...kids.map((k, i) => [k.pid, `P${i}`])]);
    const masked = (t) => [...name].reduce((s, [p, n]) => s.replaceAll(String(p), n), t);
    const lines = (parent) => [[inside, parent, 'ttys001', `${WORK_DIR}/mown`, 'claude --parity-nostart'], [kids[0].pid, 1, 'ttys002', `${WORK_DIR}/mx`, '/opt/bin/claude --model opus -n My agent --resume x'], [kids[1].pid, 1, 'ttys003', `${WORK_DIR}/my/`, 'claude'], [kids[2].pid, 1, 'ttys004', `${WORK_DIR}/mlate`, 'claude'], [kids[3].pid, 1, 'ttys005', WORK_DIR, 'claude daemon run'], [kids[4].pid, 1, 'ttys006', WORK_DIR, 'claude --print'], [kids[5].pid, 1, '??', WORK_DIR, 'claude'], [kids[6].pid, 1, 'ttys007', '', 'claude']];
    const list = (parent) => writeFileSync(process.env.PARITY_PROCS, lines(parent).map((l) => l.join('|')).join('\n') + '\n');
    const found = async () => Object.values(await sessions()).filter((s) => s.sessionId.startsWith('external-'));
    const show = async (what) => { for (const c of (await found()).sort((a, b) => a.projectPath.localeCompare(b.projectPath))) told.push(masked(`${what} ${JSON.stringify(c)}`)); told.push(`${what} own ${(await card(own)).cachedPid === inside ? 'bound' : 'unbound'}`); };
    heard.length = 0; const gone0 = removed.length;
    const late = await start({ workingDir: dir('mlate'), command: '', startupCommand: 'claude --parity-nostart', sessionTitle: 'Xlate', forceNew: true });
    list(1);
    await until('found', async () => (await found()).length >= 3, 45000).catch((e) => told.push(String(e)));
    await sleep(1500); await show('found');
    await sleep(21000); told.push(`again heard ${masked(heard.filter((i) => i.startsWith('external-') && i !== `external-${kids[2].pid}`).sort().join(' '))}`);
    heard.length = 0; list(ps('ppid', inside));
    await until('bound', async () => (await card(own)).cachedPid === inside, 45000).catch((e) => told.push(String(e)));
    // The launch in its folder has timed out by now or soon (30 s): only then is the third agent shown.
    await until('late one found', async () => (await found()).some((c) => c.projectPath.endsWith('/mlate')), 60000).catch((e) => told.push(String(e)));
    await sleep(1500); await show('bound'); told.push(`removed ${masked(removed.slice(gone0).join(' '))} own heard ${heard.filter((i) => i === own).length > 0}`);
    kids[0].kill(); await until('its end', async () => (await found()).some((c) => c.status === 'ended'), 40000).catch((e) => told.push(String(e)));
    await sleep(500); await show('ended');
    rmSync(process.env.PARITY_PROCS, { force: true }); kids.forEach((k) => k.kill());
    for (const c of await found()) { told.push(`deleted ${(await fetch(`${BASE}/api/sessions/${c.sessionId}`, { method: 'DELETE' })).status}`); await sleep(300); updates.delete(c.sessionId); }
    for (const id of [...updates.keys()]) if (id.startsWith('external-')) updates.delete(id);
    for (const id of [own, late]) { const c = await card(id); told.push(`delete ${(await fetch(`${BASE}/api/sessions/${c.sessionId}`, { method: 'DELETE' })).status}`); await sleep(600); updates.delete(c.sessionId); updates.delete(id); }
  }
  const gone = await fresh('Opsdel'); const its = (await call(`${gone.sessionId}/reconnect-ops-terminal`)).body.opsTerminalId; await sleep(500);
  const deletion = await fetch(`${BASE}/api/sessions/${gone.sessionId}`, { method: 'DELETE' }); await sleep(600);
  told.push(`deleted ${deletion.status} ops alive ${(await fetch(`${BASE}/api/terminals/${its}/output`)).status}`);
  console.log(label(`relaunch:\n  ${told.join('\n  ')}`));
  told.length = 0;
}
// Sessions on another computer, over the fake ssh (hosts under .invalid, so nothing could be reached anyway).
if (process.env.SSH_CASES !== '0') {
  const told = [];
  const dir = (n) => { mkdirSync(`${WORK_DIR}/${n}`, { recursive: true }); return `${WORK_DIR}/${n}`; };
  const all = async () => Object.values(await sessions());
  const on = async (t) => (await all()).find((s) => s.terminalId === t);
  const call = (path, body, method = 'POST') => fetch(`${BASE}/api/${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const say = (what, r) => { told.push(`${what}: ${r.status} ${JSON.stringify(r.body)}`); return r; };
  const ok = (what, test, ms = 12000) => until(what, test, ms).catch((e) => told.push(`${e} ${JSON.stringify((out.get(what.split(' ')[0]) ?? '').slice(-300))}`));
  // The line as the shell was given it (zsh echoes it, redrawn), by what the stubs print.
  const ran = (what, t) => { const o = out.get(t) ?? ''; told.push(`${what}: ${o.match(/PARITY-SSH[^\r\n]*/)?.[0]} | ${o.match(/PARITY-TMUX new-session/)?.[0] ?? ''} | ${o.match(/PARITY-STUB-REMOTE[^\r\n]*/)?.[0]} | ${o.match(/PARITY-STUB-ARGS ([^\r\n]*)/)?.[1]}`.replaceAll(process.env.HOME, '~').replace(/[^ [\]]*\/(aasc-parity-[^/]*\/home|fdhome)/g, '<home>')); };
  const login = (c) => told.push(`  card ${c?.title} ${c?.status} host ${c?.sshHost} ${JSON.stringify(c?.sshConfig)} command ${c?.sshCommand}`);
  const far = async (body) => { const t = await start({ host: 'box.invalid', username: 'me', forceNew: true, ...body }); await ok(`${t} linked`, async () => (await on(t))?.status !== 'connecting'); await sleep(300); ran(body.sessionTitle ?? 'untitled', t); login(await on(t)); return t; };
  const follow = async (what, t) => { ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: t })); await ok(`${t} ran`, () => (out.get(t) ?? '').includes('PARITY-STUB-ARGS')); await ok(`${t} linked`, async () => { const c = await on(t); return c && c.status !== 'connecting'; }); await sleep(500); ran(what, t); login(await on(t)); };
  for (const bad of [{ host: 'a;b' }, { host: 5 }, { username: 'a b' }, { username: '' }, { port: 0 }, { port: 2.5 }, { authMethod: 'x' }, { workingDir: '/x;y' }, { password: 'x'.repeat(257) }, { sessionTitle: 5 }, { resumeSessionId: "a'b" }]) say(`bad ${JSON.stringify(bad).slice(0, 40)}`, await call('terminals', { workingDir: WORK_DIR, command: 'claude', host: 'box.invalid', username: 'me', ...bad }));
  const r1 = await far({ workingDir: dir("it's far"), sessionTitle: 'Far', port: 2222, privateKeyPath: '~/.ssh/k', model: 'sonnet', effortLevel: 'ultracode', remoteControlName: 'far-rc' });
  const said = async (t, text) => ok(`${t} said ${text}`, async () => (await on(t))?.promptHistory.some((p) => p.text === text) && (await on(t)).status === 'waiting');
  await said(r1, '/remote-control far-rc'); await sleep(500);
  type(r1, 'hello far'); await said(r1, 'hello far'); await sleep(500);
  say('same host', await call('terminals', { workingDir: `${WORK_DIR}/it's far`, command: 'claude', host: 'box.invalid', username: 'me' }));
  const other = await start({ workingDir: `${WORK_DIR}/it's far`, host: 'other.invalid', username: 'slow' }); await ok(`${other} linked`, async () => (await on(other))?.status !== 'connecting'); await sleep(300); ran('other host', other); login(await on(other));
  const r2 = await far({ workingDir: dir('pw'), sessionTitle: 'Word', username: 'pw', password: 's3cret', authMethod: 'password' });
  told.push(`password shown ${(out.get(r2) ?? '').includes('s3cret')} kept ${JSON.stringify(await on(r2)).includes('s3cret')}`);
  const wrong = await call('terminals', { workingDir: dir('wrong'), command: 'claude', host: 'box.invalid', username: 'pw', password: 'nope', sessionTitle: 'Wrong', forceNew: true });
  ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: wrong.body.terminalId })); await ok('wrong gone', async () => (out.get(wrong.body.terminalId) ?? '').split('Permission denied').length === 4, 20000); await sleep(800);
  told.push(`wrong password tries ${(out.get(wrong.body.terminalId) ?? '').split('Permission denied').length - 1} card ${JSON.stringify((await all()).find((s) => s.title === 'Wrong')?.terminalId ?? null)}`);
  await far({ workingDir: dir('tmux far'), sessionTitle: 'Teefar', useTmux: true });
  const far3 = await far({ workingDir: dir("re'store"), sessionTitle: 'Back', command: '', startupCommand: 'claude --permission-mode plan', hookLevel: undefined });
  const RID = '0f0f0f0f-1111-4222-8333-444444444444';
  await far({ workingDir: dir("res'ume"), sessionTitle: 'Again far', resumeSessionId: RID, originalSessionId: RID });
  // A launch that names no user takes the last one used; this computer's own address is this computer.
  const l1 = await start({ workingDir: dir('lastuser'), sessionTitle: 'Last', forceNew: true, host: '127.0.0.1', port: 2022, privateKeyPath: '~/k' }); await ok(`${l1} linked`, async () => (await on(l1))?.status !== 'connecting'); await sleep(300); login(await on(l1)); told.push(`local ran ssh ${(out.get(l1) ?? '').includes('PARITY-SSH')}`);
  const id = async (t) => (await on(t)).sessionId;
  say('restart password', await call(`sessions/${await id(r2)}/restart-terminal`, { confirm: true }));
  say('lite far', await call(`sessions/${await id(far3)}/hook-level`, { hookLevel: 'lite' }, 'PUT'));
  const ops = say('ops far', await call(`sessions/${await id(r1)}/reconnect-ops-terminal`)); ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: ops.body.opsTerminalId })); await ok('ops ran', () => (out.get(ops.body.opsTerminalId) ?? '').includes('PARITY-SSH')); ran('ops', ops.body.opsTerminalId);
  // Its agent has moved: a restart on another computer still starts in the login's own folder.
  await call('hooks', { hook_event_name: 'SessionStart', source: 'compact', session_id: await id(r1), agent_terminal_id: r1, cwd: dir('moved') }); await ok('moved', async () => (await on(r1)).projectPath.endsWith('/moved'));
  const re = say('restart far', await call(`sessions/${await id(r1)}/restart-terminal`, { confirm: true })); await follow('restarted', re.body.terminalId); await said(re.body.terminalId, '/remote-control far-rc'); await sleep(500);
  // A folder whose name holds a quote breaks Node's unescaped `cd '…'` of these routes, so they run on a plain one.
  const cp = await far({ workingDir: dir('plain far'), sessionTitle: 'Plain', port: 2200, privateKeyPath: '/k/id', model: 'sonnet' }); type(cp, 'hi plain'); await said(cp, 'hi plain'); await sleep(500);
  for (const kind of ['fork', 'clone']) { const made = say(kind, await call(`sessions/${await id(cp)}/${kind}`)); await follow(kind, made.body.terminalId); await sleep(300); }
  const pop = say('popup', await call('sessions/spawn-floating', { originSessionId: await id(cp), mode: 'explain-native', selection: 'far words', nativeLanguage: '中文', learningLanguage: 'English' })); await follow('popup', pop.body.terminalId);
  const cid = await id(cp);
  type(cp, '/exit'); await ok(`${cp} ended`, async () => (await sessions())[cid]?.status === 'ended'); await sleep(400);
  say('resume in place', await call(`sessions/${cid}/resume`)); await ok(`${cp} back`, async () => (await sessions())[cid]?.status === 'idle'); await sleep(500); login((await sessions())[cid]);
  type(cp, '/exit'); await ok(`${cp} ended again`, async () => (await sessions())[cid]?.status === 'ended'); await sleep(400);
  type(cp, 'exit'); await ok(`${cp} closed`, async () => (await fetch(`${BASE}/api/terminals/${cp}/output`)).status === 404); await sleep(400);
  const rs = say('resume anew', await call(`sessions/${cid}/resume`)); await follow('resumed', rs.body.terminalId);
  type(rs.body.terminalId, '/exit'); await ok(`${cp} ended 3`, async () => (await sessions())[cid]?.status === 'ended'); await sleep(400); type(rs.body.terminalId, 'exit'); await sleep(1500);
  const rc = say('reconnect', await call(`sessions/${cid}/reconnect-terminal`)); await ok('reconnected', () => { ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: rc.body.terminalId })); return (out.get(rc.body.terminalId) ?? '').includes('PARITY-STUB-ARGS'); }); await sleep(1500); ran('reconnected', rc.body.terminalId);
  say('kill far', await call(`sessions/${await id(r2)}/kill`, { confirm: true })).body; await sleep(800); login((await all()).find((s) => s.title === 'Word'));
  console.log(label(`ssh:\n  ${told.join('\n  ').replace(/"(pid|killedPid)":\d+/g, '"$1":<pid>')}`));
  for (const c of await all()) early.add(c.sessionId);
}
// What a session's files say while it runs: its transcript, the status line's snapshots, a Codex rollout.
if (process.env.RUNTIME_CASES !== '0') {
  const told = [];
  const cards = async () => Object.values(await sessions());
  const hooked = (h) => post('/api/hooks', h);
  const soon = (what, test, ms = 4000) => until(what, test, ms).catch((e) => told.push(String(e)));
  const dir = `${WORK_DIR}/files`; mkdirSync(dir, { recursive: true });
  mkdirSync(`${dir}/later`, { recursive: true });
  const t = await start({ sessionTitle: 'Files', forceNew: true, workingDir: dir, effortLevel: 'low' });
  const card = async () => (await cards()).find((s) => s.terminalId === t);
  await soon('files linked', async () => (await card())?.status === 'idle');
  const { sessionId: sid, transcriptPath: file } = await card();
  mkdirSync(dirname(file), { recursive: true });
  const at = (ms = 0) => new Date(Date.now() + ms).toISOString();
  const add = (...lines) => appendFileSync(file, lines.map((l) => `${JSON.stringify({ timestamp: at(), ...l })}\n`).join(''));
  const reply = (model, text = 'ok') => ({ type: 'assistant', message: { id: 'm', model, content: [{ type: 'text', text }] } });
  const typed = (text) => ({ type: 'user', message: { content: text } });
  const stopMark = (ms) => ({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] }, timestamp: at(ms) });
  const show = async (what) => { const c = await card(); told.push(`${what}: ${c.status} model ${c.model} effort ${c.effortLevel} cancelled ${!!c.userCancelledAt} proceed ${!!c.pendingProceedAt} hooks ${!!c.stopHooksSince} runtime ${JSON.stringify(c.runtime, (k, v) => (/At$/.test(k) ? 'at' : v))} last ${c.events.at(-1)?.type} ${c.events.at(-1)?.detail}`); };
  // Node looks for a transcript it could not open at the next hook (or 30 s later).
  writeFileSync(file, ''); await hooked({ session_id: sid, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'm', cwd: dir, agent_terminal_id: t, tty_path: '/dev/ttysx', transcript_path: file }); await sleep(700);
  const heardOf = async (what, act) => { await sleep(700); const n = heard.length; await act(); await sleep(2000); told.push(`  ${what} heard ${heard.slice(n).filter((id) => id === sid).length}`); };
  await heardOf('reply', () => add(reply('claude-sonnet-5-5'))); await soon('model read', async () => (await card()).runtime?.model); await show('reply');
  await heardOf('same reply', () => add(reply('claude-sonnet-5-5')));
  await heardOf('/model', () => add({ type: 'system', subtype: 'local_command', commandRun: { command: 'model', args: 'opus' }, content: '<local-command-stdout>Set model to `Opus 5.5`</local-command-stdout>' })); await show('/model');
  await heardOf('/effort', () => add({ type: 'system', subtype: 'local_command', commandRun: { command: 'effort' }, content: 'Set effort level to high: x' })); await show('/effort');
  await heardOf('sidechain', () => add({ ...reply('claude-haiku-5-5'), isSidechain: true }));
  const snaps = process.env.AASC_RUNTIME_DIR;
  const snap = (name, body) => { writeFileSync(`${snaps}/${name}.tmp`, typeof body === 'string' ? body : JSON.stringify(body)); renameSync(`${snaps}/${name}.tmp`, `${snaps}/${name}`); };
  const line = (pct, more = {}) => ({ ts: Date.now(), model: { display_name: 'Opus 5.5' }, effort: { level: 'high' }, context: { used_percentage: pct, size: 200000, tokens: 1234, parts: { input: 1, cacheRead: 2 } }, ...more });
  await heardOf('snapshot', () => snap(`${sid}.json`, line(17))); await show('snapshot');
  await heardOf('junk snapshot', () => snap(`${sid}.json`, '{"ts":'));
  await heardOf('big snapshot', () => snap(`${sid}.json`, line(18, { pad: 'x'.repeat(17000) })));
  await heardOf('odd name', () => snap(`${sid}.x.json`, line(19)));
  writeFileSync(`${WORK_DIR}/elsewhere.json`, JSON.stringify(line(20)));
  await heardOf('linked snapshot', () => { rmSync(`${snaps}/${sid}.json`); symlinkSync(`${WORK_DIR}/elsewhere.json`, `${snaps}/${sid}.json`); }); rmSync(`${snaps}/${sid}.json`);
  snap('old.json', line(21)); utimesSync(`${snaps}/old.json`, 1, 1); snap('poke.json', line(1)); await sleep(700); told.push(`old snapshot kept ${existsSync(`${snaps}/old.json`)}`);
  chmodSync(snaps, 0o777); await heardOf('open folder', () => snap(`${sid}.json`, line(22))); chmodSync(snaps, 0o700); await show('snapshots');
  // Another session's status line keeps changing the folder while this one's reading waits to be taken.
  await heardOf('busy folder', async () => { snap(`${sid}.json`, line(23)); for (let i = 0; i < 20; i++) { snap('other.json', line(i)); await sleep(40); } }); await show('busy folder');
  // Esc: the transcript's marker ends the turn; the queue's Resume lets it go on.
  type(t, '/quiet'); await soon('quiet', async () => (await card()).status === 'prompting'); await sleep(500);
  await heardOf('typed marker', () => add(stopMark(-400))); await show('typed marker');
  add(typed('more')); await sleep(500);
  await heardOf('esc', () => add(stopMark(0))); await show('esc');
  for (const id of [sid, sid, 'nobody']) { const n = heard.length, r = await post(`/api/sessions/${id}/queue/resume`, {}); await sleep(300); told.push(`queue resume: ${r.status} ${JSON.stringify(r.body)} heard ${heard.slice(n).filter((x) => x === sid).length}`); }
  add(typed('next'), reply('claude-opus-5-5')); await sleep(500); await show('resumed');
  // The Stop hooks: over once their summary follows the answer, read when it lands and when the Stop does.
  type(t, 'hooks'); await soon('stop', async () => (await card()).status === 'waiting' && (await card()).currentPrompt === 'hooks'); await sleep(800); await show('stopped');
  await heardOf('summary', () => add({ type: 'system', subtype: 'stop_hook_summary' })); await show('summary');
  const hook = (e, more) => hooked({ session_id: sid, hook_event_name: e, cwd: dir, agent_terminal_id: t, tty_path: '/dev/ttysx', transcript_path: file, ...more });
  await hook('UserPromptSubmit', { prompt: 'again' }); await sleep(30); await hook('Stop', { last_assistant_message: 'Done.' }); await sleep(900); await show('settled already');
  // A Stop after Esc, and one that carries no answer.
  await hook('UserPromptSubmit', { prompt: 'third' }); add(typed('third'), reply('claude-opus-5-5', 'Reply **proceed** to build.')); await sleep(400); await hook('Stop', {}); await sleep(100); await show('no answer yet'); await sleep(800); await show('asks');
  await heardOf('resume asked', () => hook('SessionStart', { source: 'resume' })); await show('still asks');
  add(typed('proceed')); await sleep(400); await heardOf('resume answered', () => hook('SessionStart', { source: 'resume' })); await show('answered');
  // An answer that lands between the two looks a Stop asks for, 150 and 600 ms after it.
  await hook('UserPromptSubmit', { prompt: 'fourth' }); await sleep(100); await hook('Stop', {}); await sleep(300); add(typed('fourth'), reply('claude-opus-5-5', 'Reply **proceed** to build.')); await sleep(800); await show('asks at the second look');
  add(stopMark(0)); await sleep(500); await hook('Stop', { last_assistant_message: 'x' }); await sleep(900); await show('esc, then Stop');
  // Codex: the rollout is found by the session's id once a prompt made Codex write it.
  const cx = '0c0c0c0c-2222-4333-8444-555555555555', home = file.slice(0, file.indexOf('/.claude/')), days = `${home}/.codex/sessions/2026/11/30`;
  const codex = (e, more) => hooked({ session_id: cx, hook_event_name: e, cwd: dir, tty_path: '/dev/ttys77', cli_source: 'codex', ...more });
  const cxShow = async (what) => { const c = (await sessions())[cx]; told.push(`${what}: ${c?.status} model ${c?.model} effort ${c?.effortLevel} cancelled ${!!c?.userCancelledAt} runtime ${JSON.stringify(c?.runtime, (k, v) => (/At$/.test(k) ? 'at' : v))}`); };
  await codex('SessionStart', { source: 'startup' }); await sleep(500);
  mkdirSync(days, { recursive: true }); mkdirSync(`${home}/.codex/sessions/2025/01/01`, { recursive: true });
  const roll = `${days}/rollout-2026-11-30T10-00-00-${cx}.jsonl`, cxAdd = (...l) => appendFileSync(roll, l.map((x) => `${JSON.stringify({ timestamp: at(), ...x })}\n`).join(''));
  cxAdd({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'c1' } }, { type: 'turn_context', payload: { model: 'gpt-5.5', effort: 'high' } });
  await sleep(500); await cxShow('codex before a prompt');
  await codex('UserPromptSubmit', { prompt: 'go', turn_id: 'c1' }); await sleep(1000); await cxShow('codex a second later'); await soon('rollout read', async () => (await sessions())[cx]?.runtime?.model); await cxShow('codex');
  cxAdd({ type: 'event_msg', payload: { type: 'token_count', info: { model_context_window: 1000, last_token_usage: { total_tokens: 250 } } } }); await sleep(700); await cxShow('codex tokens');
  cxAdd({ type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted', turn_id: 'c0' } }); await sleep(700); await cxShow('codex other turn');
  cxAdd({ type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted', turn_id: 'c1' } }); await sleep(700); await cxShow('codex stopped');
  // A prompt as a card's first hook: Codex writes the file a moment later, and it is looked for again after 2 s.
  const cx2 = '0d0d0d0d-2222-4333-8444-555555555555', began = Date.now();
  await codex('UserPromptSubmit', { session_id: cx2, prompt: 'go', turn_id: 'd1' }); await sleep(900);
  appendFileSync(`${days}/rollout-2026-11-30T11-00-00-${cx2}.jsonl`, `${JSON.stringify({ timestamp: at(), type: 'turn_context', payload: { model: 'gpt-5.5', effort: 'low' } })}\n`);
  await sleep(3600 - (Date.now() - began)); told.push(`prompt first: ${JSON.stringify((await sessions())[cx2]?.runtime?.model)}`);
  await fetch(`${BASE}/api/sessions/${cx2}`, { method: 'DELETE' });
  // Hooks a page could send, and ones that are no hook.
  for (const [what, headers, body] of [['text', { 'content-type': 'text/plain' }], ['page', { 'content-type': 'application/json', origin: 'https://example.com' }], ['torn', { 'content-type': 'application/json' }, '{"a":'], ['list', { 'content-type': 'application/json' }, '[]'], ['event', { 'content-type': 'application/json' }, '{"session_id":"gate","hook_event_name":"Nope"}'], ['pid', { 'content-type': 'application/json' }, '{"session_id":"gate","hook_event_name":"Stop","claude_pid":-1}']]) {
    const r = await fetch(`${BASE}/api/hooks`, { method: 'POST', headers, body: body ?? JSON.stringify({ session_id: 'gate', hook_event_name: 'SessionStart', cwd: dir, tty_path: '/dev/ttys55' }) });
    told.push(`hook ${what}: ${r.status} ${what === 'torn' ? '' : (await r.text()).slice(0, 120)} card ${'gate' in await sessions()}`);
  }
  // Plan limits: the status line's snapshots, the rollouts, and a read the user asks for.
  const usage = process.env.AASC_USAGE_DIR, reset = Math.floor(Date.now() / 1000) + 7200;
  const limits = (five, week = 30, more = {}) => ({ session_id: 's', ts: Date.now(), rate_limits: { five_hour: { used_percentage: five, resets_at: reset }, seven_day: { used_percentage: week, resets_at: reset + 86400 } }, ...more });
  const put = (name, body) => { writeFileSync(`${usage}/${name}.tmp`, typeof body === 'string' ? body : JSON.stringify(body)); renameSync(`${usage}/${name}.tmp`, `${usage}/${name}`); };
  const plan = async (what) => { const l = await sessions(), p = (c) => c?.planUsage && JSON.stringify({ ...c.planUsage, asOf: 'at', windows: c.planUsage.windows.map((w) => `${w.minutes} ${w.usedPercent} ${w.resetsAt === reset * 1000 ? 'reset' : w.resetsAt === (reset + 86400) * 1000 ? 'week' : w.resetsAt}`) }); told.push(`${what}: claude ${p(l[sid])} codex ${p(l[cx])} on ${Object.values(l).filter((c) => c.planUsage).length}`); };
  const sync = async (what, body, text) => { const r = await fetch(`${BASE}/api/plan-usage/sync`, { method: 'POST', headers: { 'content-type': text ? 'text/plain' : 'application/json' }, body: JSON.stringify(body) }); const b = await r.json().catch(() => null); if (b?.data) { b.data.checkedAt = Math.abs(b.data.checkedAt - Date.now()) < 2000; b.data.asOf = b.data.asOf === null ? null : 'at'; } told.push(`sync ${what}: ${r.status} ${JSON.stringify(b)}`); };
  await plan('no limits yet'); await sync('nothing', { cli: 'claude' });
  const limit = async (what, act) => { await sleep(1200); const n = heard.length; await act(); await sleep(2500); told.push(`  ${what} heard ${heard.slice(n).filter((i) => i === sid).length}`); await plan(what); };
  await limit('limits', () => put('u1.json', limits(12)));
  await limit('moved', () => put('u1.json', limits(20)));
  await limit('same', () => put('u1.json', limits(20)));
  await limit('junk limits', () => put('u2.json', '{"ts":'));
  await limit('big limits', () => put('u2.json', limits(50, 30, { pad: 'x'.repeat(70000) })));
  await limit('odd limits', () => put('u.2.json', limits(51)));
  await limit('linked limits', () => { writeFileSync(`${WORK_DIR}/linked.json`, JSON.stringify(limits(52))); symlinkSync(`${WORK_DIR}/linked.json`, `${usage}/u3.json`); }); rmSync(`${usage}/u3.json`);
  writeFileSync(`${usage}/u4.json`, JSON.stringify(limits(53))); utimesSync(`${usage}/u4.json`, 1, 1); await limit('old limits', () => put('u1.json', limits(21))); told.push(`old limits kept ${existsSync(`${usage}/u4.json`)}`);
  await limit('another session', () => put('u5.json', limits(44)));
  // A reply of its own session far below what was known: the plan was reset early.
  await limit('early reset', () => put('u5.json', limits(3)));
  await limit('after it', () => put('u1.json', limits(22)));
  await sleep(1100); put('u5.json', limits(48)); await sync('now', { cli: 'claude' }); await sync('again', { cli: 'claude' }); await sync('third', { cli: 'claude' }); await sleep(1100);
  for (const [what, body, text] of [['odd', { cli: 'x' }], ['none', {}], ['list', []], ['text', { cli: 'claude' }, true]]) { await sync(what, body, text); await sleep(1100); }
  chmodSync(usage, 0o777); put('u5.json', limits(60)); await sync('open folder', { cli: 'claude' }); chmodSync(usage, 0o700); await sync('closed again', { cli: 'claude' }); await sleep(500); await plan('closed again');
  // A card launched now shows them before its CLI has sent anything.
  const later = (await post('/api/terminals', { command: 'claude', sessionTitle: 'Later', forceNew: true, workingDir: `${dir}/later` })).body.terminalId, launched = (await cards()).find((c) => c.terminalId === later);
  starts.push(later); ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: later })); told.push(`launched ${launched?.status} with limits ${!!launched?.planUsage}`); await soon('later linked', async () => (await cards()).find((c) => c.terminalId === later)?.status === 'idle');
  const tokens = (used, more) => ({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent: used, window_minutes: 300, resets_at: reset }, plan_type: 'pro', ...more } } });
  await sleep(1100); cxAdd(tokens(7)); await sync('codex', { cli: 'codex' }); await sleep(500); await plan('codex limits');
  cxAdd(tokens(8), { type: 'response_item', payload: { pad: 'x'.repeat(300_000) } }); await codex('UserPromptSubmit', { prompt: 'on', turn_id: 'c2' }); await sleep(1500); await plan('prompt reads');
  cxAdd(tokens(99, { limit_id: 'codex_other' }), tokens(9, { rate_limit_reached_type: 'primary' })); await codex('Stop', { turn_id: 'c2' }); await sleep(3500); await plan('stop reads');
  await codex('SessionEnd', { reason: 'other' }); cxAdd(tokens(10)); await sync('ended', { cli: 'codex' }); await sleep(500); await plan('ended');
  await fetch(`${BASE}/api/sessions/${cx}`, { method: 'DELETE' });
  console.log(label(`runtime:\n  ${told.join('\n  ')}`));
  for (const c of await cards()) early.add(c.sessionId);
}
// The attach card reports nothing: its 30 s connecting timeout must have run on both sides, not be racing the end.
const waitsOn = () => sessions().then((l) => Object.values(l).filter((s) => s.status === 'connecting').map((s) => s.title));
await until('every card out of connecting', async () => !(await waitsOn()).length, 40000).catch(async (e) => console.log(String(e), await waitsOn()));
await sleep(500);
const list = await sessions();
const settle = (id, c) => { if (early.has(id) && c && (c.status === 'waiting' || c.status === 'idle')) { c.status = 'waiting or idle'; for (const k of ['animationState', 'emote']) if (k in c) c[k] = 'either'; } };
for (const c of Object.values(list)) settle(c.sessionId, c);
for (const [id, u] of updates) settle(id, u.last);
// The Node process behind the front door ends the agents it found at its own pace, after they were checked above.
for (const id of [...updates.keys()]) if (id.startsWith('external-')) updates.delete(id);
// What each launch passed to the agent, in launch order.
const argsOf = (id) => (out.get(id) ?? '').match(/PARITY-STUB-ARGS ([^\r\n]*)/)?.[1] ?? null;
console.log(label(`launch args:\n${starts.map((id) => `  ${argsOf(id)}`).join('\n')}`));
const keep = ['sessionId', 'terminalId', 'status', 'title', 'projectName', 'promptCount', 'currentPrompt', 'source', 'isExternal', 'pendingProceedAt'];
// `effortLevel` is compared by value: Node sets it to undefined at times, which keeps its place unseen.
const view = process.env.FULL === '1' ? Object.values(list).map(({ effortLevel, ...c }) => ({ ...c, effortLevel })) : Object.values(list).map((s) => Object.fromEntries(keep.filter((k) => k in s).map((k) => [k, s[k]])));
await sleep(400);
console.log(label(JSON.stringify(view, null, 1) + '\nupdates ' + JSON.stringify([...updates].map(([id, u]) => ({ id, ...u })), null, 1)));
ws.close();
process.exit(0);
