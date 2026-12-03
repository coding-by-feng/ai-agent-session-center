// Dashboard sign-in live on plain Node ($NODE) and the front door with LITEPLUS_AUTH=1 ($RUST): the same steps on
// each, from no password through set, wrong passwords and the block, refresh, change and logout, with the clock
// moved on by $SKEW. Compared: status, body, Retry-After, Cache-Control and the cookie's attributes (tokens masked).
import { writeFileSync } from 'node:fs';
import http from 'node:http';
const { NODE, RUST, SKEW } = process.env;
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
let skew = 0, bad = 0, checks = 0;
const later = async (ms) => { skew += ms; writeFileSync(SKEW, String(skew)); await tick(200); };
// node:http, not fetch: fetch drops a Host header it is given.
const request = (url, { method, headers, body }) => new Promise((resolve, reject) => {
  const req = http.request(url, { method, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const cookie = [res.headers['set-cookie'] ?? []].flat().join(', ');
      const get = (n) => (n === 'set-cookie' ? (cookie || null) : (res.headers[n] ?? null));
      resolve({ status: res.statusCode, text: async () => text, headers: { get } });
    });
  });
  req.on('error', reject);
  req.end(body);
});
const cookieOf = (r) => (r.headers.get('set-cookie') ?? '').match(/auth_token=([^;]*)/)?.[1] ?? null;
const shape = async (r) => {
  const text = await r.text();
  return { status: r.status, body: text.startsWith('{') ? text : text.slice(0, 30), retry: r.headers.get('retry-after'), cache: r.headers.get('cache-control'),
    cookie: (r.headers.get('set-cookie') ?? '').replace(/auth_token=[0-9a-f]{64}/, 'auth_token=<t>') };
};
const side = (base) => {
  const jar = {};
  const ask = async (path, { method = 'GET', body, as, type = 'application/json', headers = {} } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h['content-type'] = type;
    if (as && jar[as]) h.cookie = `auth_token=${jar[as]}`;
    if (as && jar[as] === '') h.cookie = 'auth_token=gone';
    const r = await request(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const c = cookieOf(r);
    return { r, c };
  };
  return { jar, ask };
};
const sides = [side(NODE), side(RUST)];
const same = (what, v) => { checks++; const [a, b] = v.map((x) => JSON.stringify(x)); if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 300)}`); if (a !== b) { bad++; console.log(`DIFFER ${what}\n node ${a.slice(0, 600)}\n rust ${b.slice(0, 600)}`); } };
// One step on both sides; `keep` names the jar slot a new cookie goes to.
const step = async (what, path, opts = {}, keep) => {
  const out = [];
  for (const s of sides) {
    const { r, c } = await s.ask(path, opts);
    if (keep && c) s.jar[keep] = c;
    out.push(await shape(r));
  }
  same(what, out);
};
const STRONG = 'Secret-pass1', NEWER = 'Other-pass2!';
try {
  await step('status, no password', '/api/auth/status');
  await step('login, no password', '/api/auth/login', { method: 'POST', body: { password: 'x' } });
  await step('refresh, no password', '/api/auth/refresh', { method: 'POST' });
  await step('set: cross-site', '/api/auth/password', { method: 'POST', body: { password: STRONG }, headers: { 'sec-fetch-site': 'cross-site' } });
  await step('set: same-site', '/api/auth/password', { method: 'POST', body: { password: STRONG }, headers: { 'sec-fetch-site': 'same-site' } });
  await step('set: forwarded', '/api/auth/password', { method: 'POST', body: { password: STRONG }, headers: { 'x-forwarded-for': '1.2.3.4' } });
  await step('set: other host', '/api/auth/password', { method: 'POST', body: { password: STRONG }, headers: { host: 'evil.test' } });
  await step('set: not json', '/api/auth/password', { method: 'POST', body: 'password=x', type: 'text/plain' });
  await step('set: extra key', '/api/auth/password', { method: 'POST', body: { password: STRONG, x: 1 } });
  await step('set: null current', '/api/auth/password', { method: 'POST', body: { password: STRONG, current: null } });
  await step('set: too long', '/api/auth/password', { method: 'POST', body: { password: `${'A'.repeat(250)}a1!xyz7` } });
  await step('set: weak', '/api/auth/password', { method: 'POST', body: { password: 'abc' } });
  await step('set: empty', '/api/auth/password', { method: 'POST', body: { password: '' } });
  await step('set: first password', '/api/auth/password', { method: 'POST', body: { password: STRONG } }, 'setter');
  await step('status, signed out', '/api/auth/status');
  await step('status, setter', '/api/auth/status', { as: 'setter' });
  await step('login: no body', '/api/auth/login', { method: 'POST' });
  await step('login: number', '/api/auth/login', { method: 'POST', body: { password: 5 } });
  await step('login: array', '/api/auth/login', { method: 'POST', body: [STRONG] });
  for (let i = 1; i <= 4; i++) await step(`login: wrong ${i}`, '/api/auth/login', { method: 'POST', body: { password: `nope${i}` } });
  await step('login: right', '/api/auth/login', { method: 'POST', body: { password: STRONG } }, 'a');
  for (let i = 1; i <= 5; i++) await step(`login: wrong again ${i}`, '/api/auth/login', { method: 'POST', body: { password: `bad${i}` } });
  await step('status: blocked', '/api/auth/status');
  await step('login: right while blocked', '/api/auth/login', { method: 'POST', body: { password: STRONG } });
  await later(61_000);
  await step('status: blocked a minute later', '/api/auth/status');
  await later(15 * 60_000);
  await step('login: right after the block', '/api/auth/login', { method: 'POST', body: { password: STRONG } }, 'b');
  await step('status, b', '/api/auth/status', { as: 'b' });
  const oldB = sides.map((s) => s.jar.b);
  await step('refresh b', '/api/auth/refresh', { method: 'POST', as: 'b' }, 'b');
  sides.forEach((s, i) => { s.jar.oldB = oldB[i]; });
  await step('status, old b', '/api/auth/status', { as: 'oldB' });
  await step('status, new b', '/api/auth/status', { as: 'b' });
  await step('refresh, bearer', '/api/auth/refresh', { method: 'POST', headers: {} });
  await step('change: not signed in', '/api/auth/password', { method: 'POST', body: { current: STRONG, password: NEWER } });
  await step('change: no current', '/api/auth/password', { method: 'POST', body: { password: NEWER }, as: 'b' });
  await step('change: wrong current', '/api/auth/password', { method: 'POST', body: { current: 'x', password: NEWER }, as: 'b' });
  await step('change: weak new', '/api/auth/password', { method: 'POST', body: { current: STRONG, password: 'weak' }, as: 'b' });
  await step('change: right', '/api/auth/password', { method: 'POST', body: { current: STRONG, password: NEWER }, as: 'b' }, 'b');
  await step('status, a after change', '/api/auth/status', { as: 'a' });
  await step('status, b after change', '/api/auth/status', { as: 'b' });
  await step('login: old password', '/api/auth/login', { method: 'POST', body: { password: STRONG } });
  await step('login: new password', '/api/auth/login', { method: 'POST', body: { password: NEWER } }, 'c');
  await step('logout c', '/api/auth/logout', { method: 'POST', as: 'c' });
  await step('status, c after logout', '/api/auth/status', { as: 'c' });
  await later(60 * 60_000 + 1000);
  await step('status, b after an hour', '/api/auth/status', { as: 'b' });
  await step('refresh, b after an hour', '/api/auth/refresh', { method: 'POST', as: 'b' });
  await step('login: forwarded https', '/api/auth/login', { method: 'POST', body: { password: NEWER }, headers: { 'x-forwarded-proto': 'https' } });
  await step('login: bad json', '/api/auth/login', { method: 'POST', body: '{"password":' });
} catch (e) { bad++; console.log(`NOT REACHED: ${e.message}`); }
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match`);
process.exit(bad ? 1 : 0);
