// The daily review route, live: typed prompts (plain, slash commands, harness lines, blank, long,
// CJK) in sessions across projects and rooms go in through hooks, then GET /api/daily-review is
// compared between the front door ($RUST) and Node ($NODE) for several days and bad ones, before a
// summary, while one is being written (the scratch `claude` stub waits PARITY_CLAUDE_DELAY s),
// after it, and once new prompts make it stale. Summary requests: accepted, a second at once (429),
// an empty day (404), a bad day (400).
const { RUST, NODE } = process.env;
let n = 0;
const hook = (sid, event, fields = {}) => ({
  session_id: sid, cwd: `/work/${sid.split('_')[1]}`, transcript_path: `/work/${sid}.jsonl`, tty_path: `/dev/ttys6${String(n % 100).padStart(2, '0')}`,
  claude_pid: null, agent_terminal_id: null, permission_mode: 'default', hook_event_name: event, hook_sent_at: Date.now(), ...fields,
});
const send = (method, path, body) => fetch(`${RUST}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text() }));
const TEXTS = ['fix the bug', '/clear', '  /model ', '$skill', '<system-reminder>x</system-reminder>', '   ', 'line one\nline two', '中文提示', 'é'.repeat(5000), 'word '.repeat(400), '/review now'];
const sessions = ['d_alpha_1', 'd_alpha_2', 'd_beta_1', 'd_beta_2', 'd_gamma_1', 'd_中文_1'];
const prompts = async (k) => {
  for (let i = 0; i < k; i++) {
    const sid = sessions[i % sessions.length];
    if (i < sessions.length) await send('POST', '/api/hooks', hook(sid, 'SessionStart', { source: 'startup' }));
    await send('POST', '/api/hooks', hook(sid, 'UserPromptSubmit', { prompt: `${TEXTS[i % TEXTS.length]} ${n++}` }));
    await send('POST', '/api/hooks', hook(sid, 'Stop', {}));
  }
};
await prompts(30);
await send('PUT', '/api/rooms', { rooms: [
  { id: 'r1', name: 'Cloud', sessionIds: ['d_alpha_1', 'd_beta_1', 'unknown'] },
  { id: 'r2', name: 'Ünder', sessionIds: ['d_alpha_2', 'd_alpha_1'] },
  { id: 'r3', name: 'No room', sessionIds: ['d_gamma_1'] },
] });
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const QUERIES = [day(0), day(-1), day(1), '2026-02-30', 'x', '', null, 'dup'];
const url = (q) => (q === null ? '/api/daily-review' : q === 'dup' ? `/api/daily-review?day=${day(0)}&day=${day(0)}` : `/api/daily-review?day=${encodeURIComponent(q)}`);
let bad = 0, checks = 0;
const compare = async (when) => {
  for (const q of QUERIES) {
    checks++;
    const [a, b] = await Promise.all([fetch(`${NODE}${url(q)}`), fetch(`${RUST}${url(q)}`)]);
    // Each server stamps a prompt with its own clock as the hook arrives (a few ms apart), so times
    // are labelled by first appearance: the same time twice must still be the same label.
    const label = (text) => { const m = new Map(); return text.replace(/\b1[0-9]{12}\b/g, (t) => (m.has(t) || m.set(t, `<t${m.size + 1}>`), m.get(t))); };
    const [want, got] = [`${a.status} ${label(await a.text())}`, `${b.status} ${label(await b.text())}`];
    if (want === got) continue;
    if (bad++ < 2) { const at = [...want].findIndex((c, j) => c !== got[j]); console.log(`DIFFER ${when} ${q}:\n  node …${want.slice(Math.max(0, at - 150), at + 100)}\n  rust …${got.slice(Math.max(0, at - 150), at + 100)}`); }
  }
};
await compare('before');
const statuses = [];
const first = send('POST', `/api/daily-review/${day(0)}/summary`, {});
await new Promise((ok) => setTimeout(ok, 400));
await compare('while summarizing');
statuses.push((await send('POST', `/api/daily-review/${day(0)}/summary`, {})).status);
const done = await first;
statuses.unshift(done.status);
await compare('after the summary');
statuses.push((await send('POST', `/api/daily-review/${day(1)}/summary`, {})).status, (await send('POST', '/api/daily-review/nope/summary', {})).status);
await prompts(5);
await compare('stale');
const view = JSON.parse(await (await fetch(`${NODE}/api/daily-review?day=${day(0)}`)).text());
console.log(`summary requests: ${statuses.join(' ')}; summary ${JSON.stringify(done.text).slice(0, 90)}; stale=${view.summary?.stale}; ${view.promptCount} prompts in ${view.projectCount} projects`);
console.log(`${checks - bad}/${checks} answers equal`);
process.exit(bad ? 1 : 0);
