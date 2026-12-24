// The command list, known projects, prompt trace, history search and one session's history, live: both
// servers get the same rows and folders, then each request goes to Node ($NODE) and to the front door
// ($RUST, switched); status, headers and body must be the same. Run through lists-live.sh.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
const { NODE, RUST, NODE_HOME, RUST_HOME, NODE_DB, RUST_DB, KNOWN } = process.env;
const N = Number(process.argv[2] ?? 1500);
let seed = Number(process.argv[3] ?? 7);
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (n) => Math.floor(rnd() * n), pick = (a) => a[int(a.length)], chance = (p) => rnd() < p;
const sides = [{ base: NODE, home: NODE_HOME, db: NODE_DB }, { base: RUST, home: RUST_HOME, db: RUST_DB }];
const e = encodeURIComponent, q = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const now = Date.now(), DAY = 86_400_000;
const PROJECTS = [null, '', '/p/one', '/p/two', `${KNOWN}/alpha`, `${KNOWN}/alpha/.claude/worktrees/w`, `${KNOWN}/be-ta`, `${KNOWN}/gam.ma`];
const TEXTS = ['hello', 'Hello 50% off', 'foo_bar', 'foo\\bar', 'fooxbar', 'please run /raab now', '/raab', '$skill go', '/commit-commands:commit', 'see /tmp/x.png', '<task-notification>x /raab', '\n  <system-reminder>', ' \t\r\n', '', null, '   ', '\n/raab later', ' /raab', 'É é', 'ß', '中文 /plan', "it's", '"q"', 'a\tb', '/plan, then `/raab`', 'x'.repeat(4001) + ' /raab', `/plan ${'y'.repeat(5000)} /raab`, `${'y'.repeat(2100)} /plan ${'z'.repeat(2100)}`, '😀'.repeat(2100) + ' /raab', '/compact'];
// Rust makes the notes table when it is first asked for.
await fetch(`${RUST}/api/db/sessions/s1/notes`);
const sql = ['BEGIN;'];
for (let i = 0; i < 40; i++) sql.push(`INSERT INTO sessions (id, project_path, project_name, title, status, started_at, last_activity_at, archived) VALUES (${q(`s${i}`)}, ${q(pick(PROJECTS))}, ${q(pick([null, 'One', 'Two', 'ünï']))}, ${q(pick([null, '', 'T 1', '中']))}, 'ended', ${q(pick([null, now - int(60) * DAY]))}, ${q(pick([null, now - int(60) * DAY, now - 1000.5]))}, 0);`);
let t = now - 100 * DAY;
for (let i = 0; i < 700; i++) {
  t += int(4) === 0 ? 0 : int(400_000) + 1;
  if (chance(0.3)) t = now - int(120) * DAY - int(1000);
  const s = `s${int(40)}`;
  sql.push(`INSERT OR IGNORE INTO prompts (session_id, text, timestamp) VALUES (${q(s)}, ${q(pick(TEXTS))}, ${t});`);
  if (chance(0.5)) sql.push(`INSERT OR IGNORE INTO responses (session_id, text_excerpt, timestamp) VALUES (${q(s)}, ${q(pick(TEXTS))}, ${t + pick([0, 0, 5, -5])});`);
  if (chance(0.2)) sql.push(`INSERT OR IGNORE INTO tool_calls (session_id, tool_name, tool_input_summary, timestamp) VALUES (${q(s)}, 'Read', ${q(pick(TEXTS))}, ${t});`);
  if (chance(0.2)) sql.push(`INSERT INTO events (session_id, event_type, detail, timestamp) VALUES (${q(s)}, 'Stop', 'd', ${t});`);
  if (chance(0.1)) sql.push(`INSERT INTO notes (session_id, text, created_at, updated_at) VALUES (${q(s)}, ${q(pick(TEXTS) ?? 'n')}, ${t}, ${t});`);
}
sql.push('COMMIT;');
for (const s of sides) execFileSync('sqlite3', [s.db], { input: `.timeout 5000\nPRAGMA foreign_keys=OFF;\n${sql.join('\n')}` });
for (const d of ['alpha', 'be-ta', 'gam.ma', 'delta', 'pr']) mkdirSync(join(KNOWN, d), { recursive: true });
const enc = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
const put = (f, text) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); };
const skill = (name, about) => `---\nname: ${name}\ndescription: ${about}\n---\nBody\n`;
for (const s of sides) {
  for (const d of ['alpha', 'be-ta', 'gam.ma', 'delta']) mkdirSync(join(s.home, '.claude/projects', enc(join(KNOWN, d))), { recursive: true });
  mkdirSync(join(s.home, '.claude/projects', `${enc(join(KNOWN, 'alpha'))}--claude-worktrees-w`), { recursive: true });
  for (const n of ['raab', 'plan', 'x']) put(join(s.home, `.claude/commands/${n}.md`), `Does ${n}`);
  put(join(s.home, '.claude/skills/skill/SKILL.md'), skill('skill', 'Global')); put(join(s.home, '.codex/skills/skill/SKILL.md'), skill('skill', 'Codex')); put(join(s.home, '.codex/skills/.system/imagegen/SKILL.md'), skill('imagegen', 'Sys')); put(join(s.home, '.codex/prompts/plan.md'), 'Codex plan');
  put(join(s.home, 'plug/commands/commit.md'), 'Plug'); put(join(s.home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'commit-commands@m': [{ scope: 'user', installPath: join(s.home, 'plug') }] } }));
}
put(join(KNOWN, 'pr/.claude/commands/own.md'), 'Own'); put(join(KNOWN, 'pr/.claude/skills/skill/SKILL.md'), skill('skill', 'Project')); put(join(KNOWN, 'pr/.codex/prompts/p.md'), 'P');
const ask = (side, path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
  const req = request(`${side.base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) } }, (res) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => done({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString() })); res.on('error', fail); });
  req.on('error', fail); req.setTimeout(30000, () => req.destroy(new Error('timeout'))); req.end(body);
});
const DROP = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding', 'etag', 'content-length', 'x-powered-by', 'vary']);
const view = (side, r) => ({ status: r.status, headers: Object.fromEntries(Object.entries(r.headers).filter(([k]) => !DROP.has(k)).sort()), text: r.text.replaceAll(side.home, '<home>') });
let bad = 0, checks = 0; const reached = new Map(), kinds = new Set();
const both = async (label, path, opts) => {
  const [a, b] = await Promise.all(sides.map(async (s) => { try { return view(s, await ask(s, path, opts)); } catch (x) { return { error: String(x) }; } }));
  checks++; const k = `${label} ${a.status}`; reached.set(k, (reached.get(k) ?? 0) + 1); kinds.add(a.text);
  if (JSON.stringify(a) !== JSON.stringify(b) && bad++ < 12) { let i = 0; const [x, y] = [JSON.stringify(a), JSON.stringify(b)]; while (i < x.length && x[i] === y[i]) i++; console.log(`DIFFER ${label} ${path.slice(0, 200)}\n  node …${x.slice(Math.max(0, i - 150), i + 150)}\n  rust …${y.slice(Math.max(0, i - 150), i + 150)}`); }
  return a;
};
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
// A running card: newest for `delta`, which the table knows nothing of.
for (const s of sides) await ask(s, '/api/hooks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: 'live-1', hook_event_name: 'SessionStart', cwd: join(KNOWN, 'delta'), source: 'startup', claude_pid: 999999, tty_path: '/dev/ttys999' }) });
await tick(400);
const known = await both('known', '/api/known-projects');
if (JSON.parse(known.text).paths.length !== 4 || !known.text.includes('delta')) { bad++; console.log(`known projects: ${known.text}`); }
for (const [cli, p] of [['claude', ''], ['codex', ''], ['CLAUDE', join(KNOWN, 'pr')], ['codex', join(KNOWN, 'pr')], ['claude', join(KNOWN, 'none')], ['claude', `${KNOWN}//pr`], ['claude', `${KNOWN}/pr/../pr`], ['gemini', ''], ['', '']]) await both('commands', `/api/commands?cli=${e(cli)}${p ? `&projectPath=${e(p)}` : ''}`);
await both('commands', '/api/commands'); await both('commands', '/api/commands?cli=codex&cli=claude');
const usage = JSON.parse((await both('commands', '/api/commands?cli=claude')).text).usage;
if (!(usage['/raab'] > 0 && usage['/commit-commands:commit'] > 0)) { bad++; console.log(`no use counted: ${JSON.stringify(usage)}`); }
// Kept lists: a new command is not seen for 30 s.
for (const s of sides) put(join(s.home, '.claude/commands/new.md'), 'New');
await both('commands kept', '/api/commands?cli=claude');
for (const s of sides) execFileSync('sqlite3', [s.db], { input: `.timeout 5000\nPRAGMA foreign_keys=OFF;\nINSERT INTO prompts (session_id, text, timestamp) VALUES ('s1', '/plan now', ${now});` });
await both('usage kept', '/api/commands?cli=claude&projectPath=/x');
for (let i = 0; i < 42; i++) await both('session', `/api/db/sessions/${pick([`s${int(40)}`, `s${int(40)}`, 'nope', 'a%20b', 's1%2F', '%E4%B8%AD', '%ff', '%zz', '%+1', '%', 's%31', "s1'"])}`);
const QUERIES = ['', 'hello', 'HELLO', '50%', 'o_b', 'o\\b', 'o', '/raab', 'é', 'É', '中', 'ß', "it's", '"', '%', '_', '\\', 'zzz', 'a\tb', '😀', 'y z', ' '];
const value = (key) => ({ query: () => pick(QUERIES), project: () => pick(['', '/p/one', `${KNOWN}/alpha`, 'none']), session: () => pick(['', 's1', 's2', 'none']), kind: () => pick(['', 'mine', 'cmd', 'agent', 'all', 'ALL', 'x']), type: () => pick(['', 'all', 'prompts', 'responses', 'x', 'All']), dateFrom: () => pick(['', '0', String(now - int(90) * DAY), 'x', '1e12', ' 5 ', '-1', 'Infinity', '1.5']), dateTo: () => pick(['', '0', String(now - int(90) * DAY), 'x', '-Infinity', '9e99']), sortDir: () => pick(['', 'asc', 'desc', 'ASC']), page: () => pick(['', '1', '2', '3', '0', '-1', 'x', '1001', '2.9', ' 2', '2x', '1e3']), pageSize: () => pick(['', '1', '5', '50', '200', '201', '0', '-3', 'x', '7,8']) })[key]();
const some = (keys) => { const parts = []; for (const k of keys) { if (chance(0.55)) parts.push(`${k}=${e(value(k))}`); if (chance(0.06)) parts.push(`${k}=${e(value(k))}`); } return parts.sort(() => rnd() - 0.5).join('&'); };
// Within Node's own limits: 10 traces and 5 searches a second.
const batches = Math.ceil(N / 13);
for (let i = 0; i < batches; i++) {
  for (let k = 0; k < 9; k++) await both('prompts', `/api/db/prompts?${some(['query', 'project', 'session', 'kind', 'dateFrom', 'dateTo', 'sortDir', 'page', 'pageSize'])}`);
  for (let k = 0; k < 4; k++) await both('search', `/api/db/search?${chance(0.9) ? `query=${e(pick(QUERIES))}&` : ''}${some(['type', 'page', 'pageSize'])}${chance(0.05) ? '&query=o' : ''}`);
  await tick(1010);
}
for (const path of ['/api/db/prompts', '/api/db/search?query=o']) {
  await tick(1100);
  const flood = await Promise.all(sides.map(async (s) => { const out = []; for (let i = 0; i < 14; i++) out.push(await ask(s, path)); return out.map((r) => `${r.status}${r.status === 429 ? r.text : ''}`).join(' '); }));
  checks++; if (flood[0] !== flood[1] || !flood[0].includes('429')) { bad++; console.log(`DIFFER flood ${path}\n  node ${flood[0]}\n  rust ${flood[1]}`); }
}
await tick(1100);
// Not plainly this computer: Node's gates decide for both.
for (const headers of [{ 'x-forwarded-for': '1.2.3.4' }, { host: 'evil.example' }, { origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { via: '1.1 x' }]) for (const path of ['/api/commands?cli=claude', '/api/known-projects', '/api/db/prompts?query=hello', '/api/db/search?query=hello', '/api/db/sessions/s1']) await both('remote', path, { headers });
for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD']) for (const path of ['/api/commands', '/api/known-projects', '/api/db/prompts', '/api/db/search', '/api/db/sessions/none']) { await tick(250); await both(method, path, { method }); }
console.log([...reached].sort().map(([k, v]) => `${k}: ${v}`).join(', '), `(${kinds.size} different answers)`);
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} checks: lists and history match Node`);
process.exit(bad ? 1 : 0);
