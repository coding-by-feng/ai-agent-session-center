// Sign-in rules: Node's server/authManager.ts (token store, wrong-password limiter, cookie/token reading, password
// rules, scrypt) against server/src/auth.rs, through examples/auth_replay.rs. Each run gets a fresh copy of the
// module (a new import) and a fake clock; Node's random tokens and lineages are labelled T<n> / L<n> as made.
import { spawnSync } from 'node:child_process';

const [bin, cases, seed, root] = process.argv.slice(2);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];

let now = 0;
Date.now = () => now;
let sweep: (() => void) | null = null;
(globalThis as any).setInterval = (f: () => void) => { sweep = f; return 0; };

const IPS = ['127.0.0.1', '::1', '10.0.0.2', 'proxied:1.2.3.4', 'proxied:5.6.7.8', 'unknown', ''];
const DEVICES = ['p1', 'p2', 'é'];
const TICKS = [0, 1, 999, 1000, 1001, 59_000, 60_000, 899_000, 900_000, 900_001, 3_599_999, 3_600_000, 3_600_001, 7_200_000];
const COOKIES = ['auth_token=abc', 'a=1; auth_token=xyz', 'a=1;auth_token=q;auth_token=r', 'x_auth_token=1', 'auth_token=', 'a=1; auth_token=nb',
  'a=1;  auth_token=ls', 'AUTH_TOKEN=up', 'a=1 ;auth_token=sp', ';auth_token=lead', 'a=1;\tauth_token=tab', '', 'auth_token=a b;c'];
const AUTHS = [null, 'Bearer abc', 'Bearer ', 'bearer abc', 'Bearer  two', 'Basic x', 'Bearerabc'];
const URLS = ['/ws', '/ws?token=abc', '/ws?a=1&token=a%20b+c', '/ws?xtoken=1', '/ws?token=&token=2', '/ws?token=1#frag', '/ws?token', '/ws?t=1&token=%E2%82%AC', '/ws?token=%ZZ', '/token=x'];
const PASSWORDS = ['', 'a', 'Aa1!aaaa', 'Aa1aaaaa', 'aaaaaaa!', 'AAAAAAA1!', 'Aa1!', 'Ééé1!éééé', '😀😀😀😀Aa1', 'Aa1 bbbb', 'ÀBC1defg!', 'Aa1_bbbb', '\ud800Aa1bbbbb'];

const opsFor = (made: string[], lineages: string[]): any[] => {
  const ref = () => (made.length && rnd(5) ? pick(made) : pick([null, '', 'nope', 'T999']));
  const lin = () => (lineages.length && rnd(4) ? pick(lineages) : pick(['device:p1', 'device:p2', 'L999', '']));
  const k = rnd(100);
  if (k < 14) return ['create', rnd(3) ? null : pick(DEVICES)];
  if (k < 22) return ['tick', pick(TICKS)];
  if (k < 30) return ['validate', ref()];
  if (k < 38) return ['refresh', ref()];
  if (k < 42) return ['ttl', ref()];
  if (k < 45) return ['remove', ref() ?? ''];
  if (k < 49) return ['lineage', ref()];
  if (k < 52) return ['alive', lin()];
  if (k < 55) return ['device', ref()];
  if (k < 57) return ['revokeDevice', pick(DEVICES)];
  if (k < 59) return ['revokePw', rnd(2) ? null : lin()];
  if (k < 61) return ['sweep'];
  if (k < 66) return ['check', pick(IPS)];
  if (k < 76) return ['record', pick(IPS)];
  if (k < 78) return ['clear', pick(IPS)];
  if (k < 79) return rnd(20) ? ['buckets'] : ['flood', pick([1, 50, 9_990, 10_005]), pick(['f', 'proxied:g'])];
  if (k < 83) return ['cookie', rnd(6) ? pick(COOKIES) : null];
  if (k < 89) return ['extract', rnd(3) ? pick(COOKIES) : null, pick(AUTHS), pick(URLS)];
  if (k < 95) return ['problems', pick(PASSWORDS)];
  return ['locked', pick([0, 1, 59, 60, 61, 119, 120, 121, 900, 0.5])];
};

let mod = 0;
async function nodeRun(nOps: number): Promise<{ ops: any[]; want: any[] }> {
  const A = await import(`${root}/server/authManager.ts?run=${mod++}`);
  now = 1_700_000_000_000; sweep = null; A.startTokenCleanup();
  const label = new Map<string, string>(); const actual = new Map<string, string>();
  const lineLabel = new Map<string, string>(); const lineActual = new Map<string, string>();
  const made: string[] = []; const lineages: string[] = [];
  const name = (t: string | null) => (t === null ? null : label.get(t) ?? t);
  const lname = (l: string | null) => (l === null ? null : lineLabel.get(l) ?? l);
  const real = (r: string | null) => (r === null ? null : actual.get(r) ?? r);
  const lreal = (r: string | null) => (r === null ? null : lineActual.get(r) ?? r);
  const newToken = (t: string) => { const l = `T${label.size + 1}`; label.set(t, l); actual.set(l, t); made.push(l); return l; };
  const ops: any[] = []; const want: any[] = [];
  for (let i = 0; i < nOps; i++) {
    const op = opsFor(made, lineages); ops.push(op);
    const [o, a, b, c] = op;
    let r: any = null;
    switch (o) {
      case 'tick': now += a; break;
      case 'create': {
        const t = A.createToken(a ?? undefined); r = newToken(t);
        if (a === null) { const l = A.getTokenLineage(t); const ll = `L${lineLabel.size + 1}`; lineLabel.set(l, ll); lineActual.set(ll, l); lineages.push(ll); }
        else if (!lineages.includes(`device:${a}`)) lineages.push(`device:${a}`);
        break;
      }
      case 'validate': r = A.validateToken(real(a)); break;
      case 'refresh': { const t = A.refreshToken(real(a)); r = t === null ? null : newToken(t); break; }
      case 'ttl': r = A.getTokenTTL(real(a)); break;
      case 'remove': A.removeToken(real(a)); break;
      case 'lineage': r = lname(A.getTokenLineage(real(a))); break;
      case 'alive': r = A.isLineageAlive(lreal(a)); break;
      case 'device': r = A.getTokenDeviceId(real(a)); break;
      case 'revokeDevice': r = A.revokeTokensForDevice(a); break;
      case 'revokePw': r = A.revokePasswordSessions(lreal(a)).map(lname); break;
      case 'sweep': sweep?.(); break;
      case 'check': r = A.checkLoginRateLimit(a); break;
      case 'record': { const x = A.recordLoginAttempt(a); r = [x.attemptsLeft, x.lockedFor]; break; }
      case 'clear': A.clearLoginAttempts(a); break;
      case 'flood': for (let j = 0; j < a; j++) A.recordLoginAttempt(`${b}${j}`); r = A._loginBucketCount(); break;
      case 'buckets': r = A._loginBucketCount(); break;
      case 'cookie': r = A.parseCookieToken(a ?? undefined); break;
      case 'extract': r = A.extractToken({ headers: { ...(a === null ? {} : { cookie: a }), ...(b === null ? {} : { authorization: b }), host: 'localhost' }, url: c } as any); break;
      case 'problems': r = A.validatePasswordComplexity(a).errors; break;
      case 'locked': r = A.loginLockedMessage(a); break;
    }
    want.push(o === 'extract' || o === 'cookie' ? r : typeof r === 'string' && o !== 'locked' && o !== 'device' ? name(r) : r);
  }
  return { ops, want };
}

const runs: { ops: any[]; want: any[] }[] = [];
const total = Number(cases);
for (let i = 0; i < Math.ceil(total / 40); i++) runs.push(await nodeRun(40));

// scrypt: Node hashes, Rust verifies (right, wrong, malformed); Rust hashes, Node verifies.
const A = await import(`${root}/server/authManager.ts`);
const verifies: [string, string, any][] = [];
const hashes: string[] = [];
for (let i = 0; i < 40; i++) {
  const pw = pick(PASSWORDS) + (rnd(2) ? String(i) : '');
  const stored = A.hashPassword(pw);
  const [salt, h] = stored.split(':');
  const odd = [stored, `${salt}:${h.toUpperCase()}`, `${salt}:${h.slice(0, 126)}zz`, `${salt}:${h}:extra`, `:${h}`, salt, `${salt}:${'é'.repeat(128)}`, `${salt}:${h.slice(2)}`];
  for (const s of odd) for (const p of [pw, pw + 'x']) {
    let w: any; try { w = A.verifyPassword(p, s); } catch { w = 'throws'; }
    verifies.push([p, s, w]);
  }
  hashes.push(pw);
}
const lines = [...runs.map((r) => JSON.stringify(['run', r.ops])), ...verifies.map(([p, s]) => JSON.stringify(['verify', p, s])), ...hashes.map((p) => JSON.stringify(['hash', p]))];
const out = spawnSync(bin, { input: lines.join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
if (out.status !== 0) console.log(out.stderr.slice(0, 600));
const got = out.stdout.split('\n');
let bad = 0, checks = 0; const seen: Record<string, number> = {};
runs.forEach((r, i) => {
  const g = JSON.parse(got[i] ?? 'null') ?? [];
  r.ops.forEach((op, j) => {
    checks++; const key = `${op[0]}:${JSON.stringify(r.want[j]).slice(0, 12)}`; seen[op[0]] = (seen[op[0]] ?? 0) + 1;
    if (JSON.stringify(r.want[j]) !== JSON.stringify(g[j]) && bad++ < 6) console.log(`DIFFER run ${i} op ${j} ${JSON.stringify(op)} (${key})\n node ${JSON.stringify(r.want[j])}\n rust ${JSON.stringify(g[j])}`);
  });
});
verifies.forEach(([p, s, w], i) => {
  checks++; const g = JSON.parse(got[runs.length + i] ?? 'null'); seen[`verify:${w}`] = (seen[`verify:${w}`] ?? 0) + 1;
  if (JSON.stringify(w) !== JSON.stringify(g) && bad++ < 6) console.log(`DIFFER verify ${JSON.stringify([p, s])}\n node ${JSON.stringify(w)}\n rust ${JSON.stringify(g)}`);
});
hashes.forEach((p, i) => {
  checks++; const stored = JSON.parse(got[runs.length + verifies.length + i] ?? 'null');
  const ok = typeof stored === 'string' && /^[0-9a-f]{32}:[0-9a-f]{128}$/.test(stored) && A.verifyPassword(p, stored) && !A.verifyPassword(p + 'x', stored);
  if (!ok && bad++ < 6) console.log(`DIFFER Rust hash not verified by Node: ${JSON.stringify([p, stored])}`);
});
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match ${JSON.stringify(seen)}`);
process.exit(bad ? 1 : 0);
