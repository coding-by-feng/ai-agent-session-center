// Who reaches what, live on plain Node ($NODE, remote-only listener $NODE_REMOTE) and the front door with
// LITEPLUS_AUTH=1 ($RUST, $RUST_REMOTE): the same steps on each, without a password and then with one. Compared:
// status and body; for /api/sessions the ids each side shows and which of them are shared (fields that hold times
// are not the gate's business); for sockets how they close (code and reason) or that they stay open.
import http from 'node:http';
import WebSocket from 'ws';

const { NODE, RUST, NODE_REMOTE, RUST_REMOTE } = process.env;
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0, checks = 0;
const U = (n) => `0a1b2c3d-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const sides = [
  { name: 'node', base: NODE, remote: NODE_REMOTE, jar: {} },
  { name: 'rust', base: RUST, remote: RUST_REMOTE, jar: {} },
];
const cookieOf = (r) => (r.headers.get('set-cookie') ?? '').match(/auth_token=([^;]*)/)?.[1] ?? null;
// node:http, not fetch: fetch drops a Host header it is given.
const request = (url, { method, headers, body }) => new Promise((resolve, reject) => {
  const req = http.request(url, { method, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const cookie = [res.headers['set-cookie'] ?? []].flat().join(', ');
      resolve({ status: res.statusCode, text: async () => text, headers: { get: (n) => (n === 'set-cookie' ? cookie : res.headers[n]) } });
    });
  });
  req.on('error', reject);
  req.end(body);
});

const shape = async (r) => {
  const text = await r.text();
  if (!text.startsWith('{')) return { status: r.status, body: text.slice(0, 15) };
  const body = JSON.parse(text);
  // A session record: its ids and the shared ones.
  const values = Object.values(body);
  if (values.length && values.every((v) => v && typeof v === 'object' && 'sessionId' in v)) {
    return { status: r.status, ids: Object.keys(body).sort(), shared: Object.keys(body).filter((k) => body[k].remoteVisible === true).sort() };
  }
  if ('uptime' in body) return { status: r.status, keys: Object.keys(body) };
  return { status: r.status, body };
};

const ask = async (s, path, { method = 'GET', body, as, headers = {}, remote = false, query } = {}) => {
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (as === 'gone') h.cookie = 'auth_token=gone';
  else if (as) h.cookie = `auth_token=${s.jar[as]}`;
  if (query) path += `${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(s.jar[query])}`;
  if (h.authorization === 'bearer') h.authorization = `Bearer ${s.jar.a}`;
  return request(`${remote ? s.remote : s.base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
};

const same = (what, v) => {
  checks++;
  const [a, b] = v.map((x) => JSON.stringify(x));
  if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 300)}`);
  if (a !== b) { bad++; console.log(`DIFFER ${what}\n node ${a.slice(0, 600)}\n rust ${b.slice(0, 600)}`); }
};

const step = async (what, path, opts = {}, keep) => {
  const out = [];
  for (const s of sides) {
    const r = await ask(s, path, opts);
    const c = cookieOf(r);
    if (keep && c) s.jar[keep] = c;
    out.push(await shape(r));
  }
  same(what, out);
};

// How a socket ends within a second: its close code and reason, or 'open' (a first message, or still open).
const socket = (s, { headers = {}, as, remote = false, path = '/' } = {}) => new Promise((resolve) => {
  const h = { ...headers };
  if (as === 'gone') h.cookie = 'auth_token=gone';
  else if (as) h.cookie = `auth_token=${s.jar[as]}`;
  const base = (remote ? s.remote : s.base).replace('http', 'ws');
  const ws = new WebSocket(`${base}${path}`, { headers: h });
  const done = (v) => { clearTimeout(timer); ws.removeAllListeners(); ws.on('error', () => {}); try { ws.terminate(); } catch {} resolve(v); };
  const timer = setTimeout(() => done('open'), 1000);
  ws.on('message', () => done('open'));
  ws.on('close', (code, reason) => done({ code, reason: reason.toString() }));
  ws.on('error', (e) => done({ error: e.message.replace(/\d+/g, 'N') }));
});
const wsStep = async (what, opts) => same(what, await Promise.all(sides.map((s) => socket(s, opts))));

const hook = async (s, o) => {
  const r = await ask(s, '/api/hooks', { method: 'POST', body: { hook_sent_at: Date.now(), ...o } });
  if (r.status !== 200) throw new Error(`hook on ${s.name}: ${r.status} ${await r.text()}`);
};

const FWD = { 'x-forwarded-for': '1.2.3.4' };
const STRONG = 'Secret-pass1';
try {
  // Node's remote-only listener starts once the server is ready.
  for (const s of sides) for (let i = 0; i < 40 && !(await fetch(`${s.remote}/api/health-check`).then(() => true, () => false)); i++) await tick(250);

  // ── No password ──
  await step('sessions, local, none yet', '/api/sessions');
  for (const s of sides) {
    for (const n of [1, 2, 3]) await hook(s, { session_id: U(n), cwd: `/p/project-${n}`, claude_pid: 999990 + n, hook_event_name: 'SessionStart', source: 'startup', tty_path: `/dev/ttys9${n}`, cli_source: 'claude', transcript_path: '' });
  }
  await tick(500);
  await step('share 1', `/api/sessions/${U(1)}/remote-visible`, { method: 'PUT', body: { remoteVisible: true } });
  await step('share 3, then not', `/api/sessions/${U(3)}/remote-visible`, { method: 'PUT', body: { remoteVisible: true } });
  await step('unshare 3', `/api/sessions/${U(3)}/remote-visible`, { method: 'PUT', body: { remoteVisible: false } });
  await step('sessions, local', '/api/sessions');
  await step('sessions, forwarded', '/api/sessions', { headers: FWD });
  await step('sessions, other host', '/api/sessions', { headers: { host: 'evil.test' } });
  await step('sessions, cross-site', '/api/sessions', { headers: { 'sec-fetch-site': 'cross-site' } });
  await step('sessions, foreign origin', '/api/sessions', { headers: { origin: 'http://evil.test' } });
  await step('sessions, remote listener', '/api/sessions', { remote: true });
  await step('SESSIONS upper case, forwarded', '/API/sessions', { headers: FWD });
  await step('health, forwarded', '/api/health-check', { headers: FWD });
  await step('no such api route, forwarded', '/api/nope', { headers: FWD });
  await step('auth status, forwarded', '/api/auth/status', { headers: FWD });
  await step('auth status, remote listener', '/api/auth/status', { remote: true });
  await step('hooks, forwarded', '/api/hooks', { method: 'POST', body: { session_id: U(9), hook_event_name: 'SessionStart' }, headers: FWD });
  await step('page, forwarded', '/', { headers: FWD });
  await wsStep('socket, local', {});
  await wsStep('socket, forwarded', { headers: FWD });
  await wsStep('socket, remote listener', { remote: true });
  await wsStep('socket, foreign origin', { headers: { origin: 'http://evil.test' } });
  await wsStep('socket, bad origin', { headers: { origin: 'null' } });

  // ── With a password ──
  await step('set the password', '/api/auth/password', { method: 'POST', body: { password: STRONG } });
  await step('log in', '/api/auth/login', { method: 'POST', body: { password: STRONG } }, 'a');
  await step('sessions, local, no token', '/api/sessions');
  await step('sessions, forwarded, no token', '/api/sessions', { headers: FWD });
  await step('sessions, local, token', '/api/sessions', { as: 'a' });
  await step('sessions, forwarded, token', '/api/sessions', { as: 'a', headers: FWD });
  await step('sessions, other host, token', '/api/sessions', { as: 'a', headers: { host: 'evil.test' } });
  await step('sessions, forwarded, bearer', '/api/sessions', { headers: { ...FWD, authorization: 'bearer' } });
  await step('sessions, forwarded, ?token=', '/api/sessions', { headers: FWD, query: 'a' });
  await step('sessions, remote listener, token', '/api/sessions', { as: 'a', remote: true });
  await step('sessions, forwarded, ended token', '/api/sessions', { as: 'gone', headers: FWD });
  await step('health, forwarded, token', '/api/health-check', { as: 'a', headers: FWD });
  await step('no such api route, local, no token', '/api/nope');
  await step('auth status, forwarded, token', '/api/auth/status', { as: 'a', headers: FWD });
  await wsStep('socket, local, no token', {});
  await wsStep('socket, local, ended token', { as: 'gone' });
  await wsStep('socket, local, token', { as: 'a' });
  await wsStep('socket, foreign origin, token', { as: 'a', headers: { origin: 'http://evil.test' } });
  // The visibility steps meant something only if there were sessions and some were withheld.
  const local = await shape(await ask(sides[1], '/api/sessions', { as: 'a' }));
  const remote = await shape(await ask(sides[1], '/api/sessions', { as: 'a', headers: FWD }));
  if (!(local.ids?.length === 3 && remote.ids?.length === 1)) { bad++; console.log(`VACUOUS local ${JSON.stringify(local)} remote ${JSON.stringify(remote)}`); }
} catch (e) {
  bad++;
  console.log(`FAILED ${e.stack}`);
}
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match`);
process.exit(bad ? 1 : 0);
