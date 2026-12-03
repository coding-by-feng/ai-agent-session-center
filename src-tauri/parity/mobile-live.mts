// Phone pairing live (plan S4b) on plain Node and the front door with LITEPLUS_AUTH=1, each bound to this Mac's
// home-network address ($LAN) with its 127.0.0.1 companion. The desktop's calls go to 127.0.0.1 with the session the
// password set; the fake phone calls the home-network address, so both servers see a remote device. It pairs,
// waits for Allow, signs in, proves the Mac, asks for its paths, is renamed, signed out, unpaired and revoked; a
// password change unpairs the rest; then the limiter. Random values (codes, ids, tokens, times, the TLS pin, the
// port) are masked; each proof is checked against what Node's own deviceProofs.ts computes from that side's values.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, symlinkSync } from 'node:fs';

const { NODE, RUST, LAN, ROOT } = process.env as Record<string, string>;
const P = await import(`${ROOT}/server/mobile/deviceProofs.ts`);
const STRONG = 'Correct-horse-9!battery';
const NEWER = 'Another-horse-7!staple';

type Side = { port: string; cookie: string; vars: Record<string, string>; pin: string | null; link: string };
const sides: Side[] = [NODE, RUST].map((port) => ({ port, cookie: '', vars: {}, pin: null, link: '' }));
let bad = 0, checks = 0, known = 0;

/** One request: to 127.0.0.1 (`local`) or the home-network address; JSON in, status/body/cookie out. */
async function ask(side: Side, path: string, o: { method?: string; body?: unknown; raw?: string; type?: string; local?: boolean; headers?: Record<string, string>; cookie?: boolean; bearer?: string } = {}) {
  const host = o.local ? '127.0.0.1' : LAN;
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.body !== undefined || o.raw !== undefined) headers['content-type'] = o.type ?? 'application/json';
  if (o.cookie && side.cookie) headers.cookie = `auth_token=${side.cookie}`;
  if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
  const res = await fetch(`http://${host}:${side.port}${path}`, {
    method: o.method ?? 'GET',
    headers,
    body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
  });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, body, setCookie: res.headers.get('set-cookie') };
}

/** Random values out, by the name each first appeared under on that side. */
function mask(side: Side, v: unknown): unknown {
  let text = JSON.stringify(v);
  for (const [name, value] of Object.entries(side.vars)) if (value) text = text.split(value).join(`<${name}>`);
  text = text
    .replace(/"port":\d+/g, '"port":0')
    .replace(/"codeRef":"[0-9a-f]{32}"/g, '"codeRef":"<a ref>"')
    .replace(/"confirmCode":"\d{6}"/g, '"confirmCode":"<a confirm code>"')
    .replace(/\b[A-HJ-NP-Z2-9]{10}\b/g, '<a code>')
    .replace(new RegExp(`\\b${side.port}\\b`, 'g'), '<port>')
    .replace(/"(expiresAt|createdAt|approvedAt|lastSeenAt|retryAfter)":\d+(\.\d+)?/g, '"$1":0')
    .replace(/\b[0-9a-f]{64}\b/g, '<hex64>');
  if (side.pin) text = text.split(side.pin).join('<pin>');
  return JSON.parse(text);
}

function same(what: string, v: unknown[]) {
  checks++;
  const [a, b] = v.map((x, i) => JSON.stringify(mask(sides[i], x)));
  if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 300)}`);
  if (a !== b) { bad++; console.log(`DIFFER ${what}\n node ${a.slice(0, 600)}\n rust ${b.slice(0, 600)}`); }
}

/** The same step on both sides; `keep` names the values to remember from each side's answer. */
async function step(what: string, f: (s: Side) => Promise<any>, keep?: (s: Side, r: any) => void) {
  const got = await Promise.all(sides.map(async (s) => { const r = await f(s); keep?.(s, r); return r; }));
  // Express's error page: the stack in development, "Bad Request" packaged; the front door sends the packaged one.
  const page = (b: unknown) => (typeof b === 'string' && b.startsWith('<!DOCTYPE html>') ? '<an error page>' : b);
  same(what, got.map((r) => ({ status: r.status, body: page(r.body), cookie: r.setCookie?.replace(/auth_token=[0-9a-f]+/, 'auth_token=<t>') ?? null })));
  return got;
}

/** A difference the plan chose (left-out features): shown, not counted. */
async function knownDiff(what: string, f: (s: Side) => Promise<any>) {
  const got = await Promise.all(sides.map(f));
  known++;
  console.log(`KNOWN ${what}\n node ${JSON.stringify(mask(sides[0], { status: got[0].status, body: got[0].body })).slice(0, 300)}\n rust ${JSON.stringify(mask(sides[1], { status: got[1].status, body: got[1].body })).slice(0, 300)}`);
}

function truth(what: string, f: (s: Side) => boolean) {
  same(what, sides.map(f));
  if (!f(sides[0])) { bad++; console.log(`FALSE on both? ${what}`); }
}

const hex = () => randomBytes(32).toString('hex');
let password = STRONG;
/** A right password from the phone's address: its limiter bucket starts over (Node's login clears it). */
const relieve = (why: string) => step(`login from the phone (${why})`, (s) => ask(s, '/api/auth/login', { method: 'POST', body: { password } }));
const sessionProof = (s: Side, nonce: string) => P.proofForToken(s.vars.token, nonce ?? 'none');

// Before a password: the phone's routes refuse, the desktop can't make a code.
await step('pair, no password', (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: 'ABCDEFGHJK', label: 'x', platform: 'ios' } }));
await step('unpair, no password', (s) => ask(s, '/api/mobile/unpair', { method: 'POST', body: {} }));
await step('pairing, no password', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', body: {}, local: true }));
await step('devices, no password', (s) => ask(s, '/api/mobile/devices', { local: true }));
await step('set the password', (s) => ask(s, '/api/auth/password', { method: 'POST', body: { password: STRONG }, local: true }), (s, r) => {
  s.cookie = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? '';
  s.vars.pwtoken = s.cookie;
});
truth('a session cookie came back', (s) => s.cookie.length === 64);

// The desktop's routes: this machine only, signed in.
await step('devices from the phone', (s) => ask(s, '/api/mobile/devices', { cookie: true }));
await step('devices, signed out', (s) => ask(s, '/api/mobile/devices', { local: true }));
await step('devices, empty', (s) => ask(s, '/api/mobile/devices', { local: true, cookie: true }));
await step('devices, case and slash', (s) => ask(s, '/api/mobile/DEVICES/', { local: true, cookie: true }));
await step('pairing, same-site', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', body: {}, local: true, cookie: true, headers: { 'sec-fetch-site': 'same-site' } }));
await step('addresses', (s) => ask(s, '/api/mobile/pairing/addresses', { local: true, cookie: true }));
await step('pairing, bad include', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', body: { include: ['lan', 'lan'] }, local: true, cookie: true }));
await step('pairing, extra key', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', body: { x: 1 }, local: true, cookie: true }));
await step('pairing, public only', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', body: { include: ['public'] }, local: true, cookie: true }));
await step('pairing, bad JSON', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', raw: '{nope', local: true, cookie: true }));
await step('bad JSON from the phone', (s) => ask(s, '/api/mobile/devices', { method: 'POST', raw: '{nope' }));
for (const n of [1, 2, 3]) {
  await step(`pairing code ${n}`, (s) => ask(s, '/api/mobile/pairing', { method: 'POST', body: n === 2 ? { include: ['lan'] } : undefined, local: true, cookie: true }), (s, r) => {
    s.vars[`code${n}`] = r.body?.data?.code;
    s.vars[`ref${n}`] = r.body?.data?.codeRef;
    s.pin ??= r.body?.data?.target?.tlsFingerprint ?? null;
    if (n === 1) s.link = r.body?.data?.link ?? '';
  });
}
truth('the link names the LAN address, pin, port and code', (s) => {
  const fields = new URLSearchParams(s.link.split('#')[1] ?? '');
  return fields.get('lan') === LAN && fields.get('fp') === s.pin && fields.get('p') === s.port && fields.get('mc') === s.vars.code1 && s.pin?.length === 64;
});
await step('pairing, a fourth', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', local: true, cookie: true, body: {} }));
await step('cancel, not a ref', (s) => ask(s, '/api/mobile/pairing/xyz', { method: 'DELETE', local: true, cookie: true }));
await step('cancel, unknown ref', (s) => ask(s, `/api/mobile/pairing/${'a'.repeat(32)}`, { method: 'DELETE', local: true, cookie: true }));
await step('cancel code 3', (s) => ask(s, `/api/mobile/pairing/${s.vars.ref3}`, { method: 'DELETE', local: true, cookie: true }));
await step('cancel code 3 again', (s) => ask(s, `/api/mobile/pairing/${s.vars.ref3}`, { method: 'DELETE', local: true, cookie: true }));
await step('cloud phones', (s) => ask(s, '/api/mobile/cloud-phones', { local: true, cookie: true }));
await step('cloud phones, same-site', (s) => ask(s, '/api/mobile/cloud-phones', { local: true, cookie: true, headers: { 'sec-fetch-site': 'same-site' } }));
await step('remove unlinked', (s) => ask(s, '/api/mobile/cloud-phones/remove-unlinked', { method: 'POST', local: true, cookie: true }));

// The phone pairs.
await step('pair, cross-site', (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: {}, headers: { 'sec-fetch-site': 'cross-site' } }));
await step('pair, not JSON', (s) => ask(s, '/api/mobile/pair', { method: 'POST', raw: 'code=x', type: 'text/plain' }));
await step('pair, no body', (s) => ask(s, '/api/mobile/pair', { method: 'POST' }));
await step('pair, bad body', (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: 'AB', label: 'x', platform: 'ios' } }));
await step('pair, wrong code', (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: 'ZZZZZZZZZZ', label: 'x', platform: 'ios' } }));
await step('pair', (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: s.vars.code1.toLowerCase().replace(/(.{5})/, '$1-'), label: '  Kason’s\u0007 iPhone  ', platform: 'ios', beCodeRef: 'abc_1' } }), (s, r) => {
  s.vars.id1 = r.body?.data?.deviceId;
  s.vars.token = r.body?.data?.deviceToken;
  s.vars.confirm1 = r.body?.data?.confirmCode;
});
await step('pair, used code', (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: s.vars.code1, label: 'x', platform: 'ios' } }));
await step('challenge, bad id', (s) => ask(s, '/api/mobile/challenge', { method: 'POST', body: { deviceId: 'nope' } }));
const signIn = async (what: string) => {
  await step(`${what}: challenge`, (s) => ask(s, '/api/mobile/challenge', { method: 'POST', body: { deviceId: s.vars.id1 } }), (s, r) => { s.vars.nonce = r.body?.data?.nonce; });
  return step(`${what}: session`, (s) => ask(s, '/api/mobile/session', { method: 'POST', body: { deviceId: s.vars.id1, nonce: s.vars.nonce, proof: sessionProof(s, s.vars.nonce) } }), (s, r) => {
    if (r.body?.data?.token) s.vars.session = r.body.data.token;
  });
};
await signIn('pending');
await step('devices, pending', (s) => ask(s, '/api/mobile/devices', { local: true, cookie: true }));
await step('approve, bad replaces', (s) => ask(s, `/api/mobile/devices/${s.vars.id1}/approve`, { method: 'POST', body: { replaces: ['x'] }, local: true, cookie: true }));
await step('approve, unknown', (s) => ask(s, `/api/mobile/devices/${randomUUID()}/approve`, { method: 'POST', local: true, cookie: true }));
const twin = randomUUID();
await step('approve', (s) => ask(s, `/api/mobile/devices/${s.vars.id1}/approve`, { method: 'POST', body: { replaces: [twin] }, local: true, cookie: true }));
await step('approve again', (s) => ask(s, `/api/mobile/devices/${s.vars.id1}/approve`, { method: 'POST', local: true, cookie: true }));
await step('session, wrong proof', (s) => ask(s, '/api/mobile/session', { method: 'POST', body: { deviceId: s.vars.id1, nonce: 'n'.repeat(20), proof: hex() } }));
await relieve('after the first refusals');
await signIn('approved');
truth('a phone session came back', (s) => s.vars.session?.length === 64);
await step('session over "https"', async (s) => {
  await ask(s, '/api/mobile/challenge', { method: 'POST', body: { deviceId: s.vars.id1 } }).then((r) => { s.vars.nonce2 = r.body?.data?.nonce; });
  return ask(s, '/api/mobile/session', { method: 'POST', body: { deviceId: s.vars.id1, nonce: s.vars.nonce2, proof: sessionProof(s, s.vars.nonce2) }, headers: { 'x-forwarded-proto': 'https' } });
});

// Signed in: the session lets the phone in, and the Mac proves itself.
await step('a phone route with the session', (s) => ask(s, '/api/auth/status', { bearer: s.vars.session }));
await step('a route off the phone table', (s) => ask(s, '/api/settings', { bearer: s.vars.session }));
await step('paths, no session', (s) => ask(s, '/api/mobile/paths', { method: 'POST', body: { nonce: hex() } }));
await step('paths, password session', (s) => ask(s, '/api/mobile/paths', { method: 'POST', body: { nonce: hex() }, bearer: s.vars.pwtoken }));
await step('paths, bad nonce', (s) => ask(s, '/api/mobile/paths', { method: 'POST', body: { nonce: 'x' }, bearer: s.vars.session }));
const pathsNonce = hex();
const paths = await step('paths', (s) => ask(s, '/api/mobile/paths', { method: 'POST', body: { nonce: pathsNonce }, bearer: s.vars.session }));
truth('the paths proof is the phone key over tailnet and port', (s) => {
  const d = paths[sides.indexOf(s)].body?.data ?? {};
  const want = P.challengeProof(P.hashSecret(s.vars.token), `${P.PATHS_PROOF_PREFIX}${pathsNonce}:${d.tailnet ?? '-'}:${d.port}`);
  return d.proof === want && String(d.port) === s.port;
});
truth('the TLS proof is over the pin served', (s) => {
  const d = paths[sides.indexOf(s)].body?.data ?? {};
  return d.tlsFingerprint === s.pin && d.tlsProof === P.challengeProof(P.hashSecret(s.vars.token), `${P.TLS_PROOF_PREFIX}${pathsNonce}:${s.pin}`);
});
// The folder picker (plan S4c): the same tree under each side's home, listed by the phone and the desktop.
for (const s of sides) {
  const r = await ask(s, '/api/folders?path=~', { bearer: s.vars.session });
  s.vars.home = r.body?.data?.home ?? '';
  for (const d of ['pick/a10', 'pick/a2', 'pick/B', 'pick/.hidden', 'pick/keys.pem', 'pick/Library', 'Library/x', 'pick/deep/er'])
    mkdirSync(`${s.vars.home}/${d}`, { recursive: true });
  symlinkSync(`${s.vars.home}/Library`, `${s.vars.home}/pick/lib-link`);
  symlinkSync('/etc', `${s.vars.home}/pick/out-link`);
}
truth('each side named its home', (s) => s.vars.home.length > 1);
await step('folders, signed out', (s) => ask(s, '/api/folders?path=~/pick'));
await step('folders, phone', (s) => ask(s, '/api/folders?path=~/pick', { bearer: s.vars.session }));
await step('folders, phone, plus and repeat', (s) => ask(s, '/api/folders?path=~/pick/deep&path=~', { bearer: s.vars.session }));
await step('folders, phone, absolute', (s) => ask(s, `/api/folders?path=${encodeURIComponent(s.vars.home + '/pick/deep/')}`, { bearer: s.vars.session }));
await step('folders, phone, Library', (s) => ask(s, '/api/folders?path=~/Library', { bearer: s.vars.session }));
await step('folders, phone, hidden', (s) => ask(s, '/api/folders?path=~/pick/.hidden', { bearer: s.vars.session }));
await step('folders, phone, link out', (s) => ask(s, '/api/folders?path=~/pick/out-link', { bearer: s.vars.session }));
await step('folders, phone, link to Library', (s) => ask(s, '/api/folders?path=~/pick/lib-link', { bearer: s.vars.session }));
await step('folders, phone, missing', (s) => ask(s, '/api/folders?path=~/pick/none', { bearer: s.vars.session }));
await step('folders, phone, outside', (s) => ask(s, '/api/folders?path=/etc', { bearer: s.vars.session }));
await step('folders, phone, too long', (s) => ask(s, `/api/folders?path=~/${'x'.repeat(1030)}`, { bearer: s.vars.session }));
await step('folders, desktop, too long', (s) => ask(s, `/api/folders?path=~/${'x'.repeat(1030)}`, { local: true, cookie: true }));
await step('folders, desktop, outside', (s) => ask(s, '/api/folders?path=/etc', { local: true, cookie: true }));
await step('folders, desktop', (s) => ask(s, '/api/folders?path=~/pick', { local: true, cookie: true }));
await step('folders, phone, POST', (s) => ask(s, '/api/folders', { method: 'POST', body: {}, bearer: s.vars.session }));
// The budget: 60 lists a minute per phone, the refused ones above included.
await step('folders, phone, up to the budget', async (s) => {
  const got: number[] = [];
  for (let i = 0; i < 60; i++) got.push((await ask(s, '/api/folders?path=~/pick/deep', { bearer: s.vars.session })).status);
  return { status: 200, body: { first429: got.indexOf(429), refused: got.filter((c) => c === 429).length, listed: got.filter((c) => c === 200).length } };
});
await step('folders, phone, over the budget', (s) => ask(s, '/api/folders?path=~/pick', { bearer: s.vars.session }));
await step('folders, phone, refused path over the budget', (s) => ask(s, '/api/folders?path=/etc', { bearer: s.vars.session }));
await step('folders, desktop, no budget', (s) => ask(s, '/api/folders?path=~/pick/deep', { local: true, cookie: true }));
await step('backend code, password session', (s) => ask(s, '/api/mobile/backend-code', { method: 'POST', body: {}, bearer: s.vars.pwtoken }));
await step('backend code, extra key', (s) => ask(s, '/api/mobile/backend-code', { method: 'POST', body: { x: 1 }, bearer: s.vars.session }));
await step('backend code', (s) => ask(s, '/api/mobile/backend-code', { method: 'POST', raw: '', bearer: s.vars.session }));
const phoneNonce = hex();
const idents = await step('identify, this phone', (s) => ask(s, '/api/mobile/identify', { method: 'POST', body: { tag: P.proofForToken(s.vars.token, `${P.WHO_TAG_PREFIX}${phoneNonce}`), nonce: phoneNonce } }));
truth('the Mac proves itself over the address the phone reached', (s) => {
  const want = P.challengeProof(P.hashSecret(s.vars.token), `${P.MAC_PROOF_PREFIX}${phoneNonce}:${LAN}:${s.port}`);
  return idents[sides.indexOf(s)].body?.data?.proof === want;
});
const decoys = await step('identify, a stranger', (s) => ask(s, '/api/mobile/identify', { method: 'POST', body: { tag: hex(), nonce: phoneNonce } }));
truth('a stranger gets a decoy of the same shape', (s) => /^[0-9a-f]{64}$/.test(decoys[sides.indexOf(s)].body?.data?.proof ?? ''));
await step('identify, bad tag', (s) => ask(s, '/api/mobile/identify', { method: 'POST', body: { tag: 'x', nonce: phoneNonce } }));
await step('enroll, bad body', (s) => ask(s, '/api/mobile/enroll', { method: 'POST', body: {} }));
await step('enroll', (s) => ask(s, '/api/mobile/enroll', { method: 'POST', body: { macDeviceId: randomUUID(), ticket: 'a'.repeat(43), phoneKey: 'b'.repeat(87), nonce: hex(), platform: 'ios' } }));
await step('account switch, bad body', (s) => ask(s, '/api/mobile/pairing/account-enroll', { method: 'PUT', body: { enabled: 1 }, local: true, cookie: true }));
await step('account switch off', (s) => ask(s, '/api/mobile/pairing/account-enroll', { method: 'PUT', body: { enabled: false }, local: true, cookie: true }));
await step('devices, account switch off', (s) => ask(s, '/api/mobile/devices', { local: true, cookie: true }));

// The desktop manages it.
await step('rename, too long', (s) => ask(s, `/api/mobile/devices/${s.vars.id1}`, { method: 'PATCH', body: { label: 'x'.repeat(81) }, local: true, cookie: true }));
await step('rename, blank', (s) => ask(s, `/api/mobile/devices/${s.vars.id1}`, { method: 'PATCH', body: { label: '   ' }, local: true, cookie: true }));
await step('rename', (s) => ask(s, `/api/mobile/devices/${s.vars.id1}`, { method: 'PATCH', body: { label: '  Desk phone  ' }, local: true, cookie: true }));
await step('rename, unknown', (s) => ask(s, `/api/mobile/devices/${randomUUID()}`, { method: 'PATCH', body: { label: 'x' }, local: true, cookie: true }));
await step('sign out', (s) => ask(s, `/api/mobile/devices/${s.vars.id1}/sign-out`, { method: 'POST', local: true, cookie: true }));
await step('signed out: paths', (s) => ask(s, '/api/mobile/paths', { method: 'POST', body: { nonce: hex() }, bearer: s.vars.session }));
await relieve('after the signed-in refusals');
await signIn('after sign-out');
await step('unpair, bad proof', (s) => ask(s, '/api/mobile/unpair', { method: 'POST', body: { deviceId: s.vars.id1, nonce: 'n'.repeat(20), proof: hex() } }));
await step('unpair', async (s) => {
  const c = await ask(s, '/api/mobile/challenge', { method: 'POST', body: { deviceId: s.vars.id1 } });
  return ask(s, '/api/mobile/unpair', { method: 'POST', body: { deviceId: s.vars.id1, nonce: c.body?.data?.nonce, proof: sessionProof(s, c.body?.data?.nonce) } });
});
await step('unpaired: paths', (s) => ask(s, '/api/mobile/paths', { method: 'POST', body: { nonce: hex() }, bearer: s.vars.session }));
await signIn('unpaired');
await relieve('after unpair');
await step('devices, after unpair', (s) => ask(s, '/api/mobile/devices', { local: true, cookie: true }));

// A second phone: denied while pending; a third: revoked once active; a fourth: unpaired by a password change.
const pairNew = async (n: number) => {
  await step(`code for phone ${n}`, (s) => ask(s, '/api/mobile/pairing', { method: 'POST', local: true, cookie: true }), (s, r) => { s.vars[`c${n}`] = r.body?.data?.code; });
  await step(`phone ${n} pairs`, (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: s.vars[`c${n}`], label: `Phone ${n}`, platform: 'android' } }), (s, r) => {
    s.vars[`id${n}`] = r.body?.data?.deviceId;
    s.vars[`tok${n}`] = r.body?.data?.deviceToken;
  });
};
await pairNew(2);
await step('deny phone 2', (s) => ask(s, `/api/mobile/devices/${s.vars.id2}`, { method: 'DELETE', local: true, cookie: true }));
await step('deny phone 2 again', (s) => ask(s, `/api/mobile/devices/${s.vars.id2}`, { method: 'DELETE', local: true, cookie: true }));
await pairNew(3);
await step('approve phone 3', (s) => ask(s, `/api/mobile/devices/${s.vars.id3}/approve`, { method: 'POST', local: true, cookie: true }));
await step('revoke phone 3', (s) => ask(s, `/api/mobile/devices/${s.vars.id3}`, { method: 'DELETE', local: true, cookie: true }));
await pairNew(4);
await step('approve phone 4', (s) => ask(s, `/api/mobile/devices/${s.vars.id4}/approve`, { method: 'POST', local: true, cookie: true }));
await step('devices, before the change', (s) => ask(s, '/api/mobile/devices', { local: true, cookie: true }));
await step('change the password', (s) => ask(s, '/api/auth/password', { method: 'POST', body: { current: STRONG, password: NEWER }, local: true, cookie: true }), (s, r) => {
  s.cookie = /auth_token=([0-9a-f]+)/.exec(r.setCookie ?? '')?.[1] ?? s.cookie;
});
password = NEWER;
await step('devices, after the change', (s) => ask(s, '/api/mobile/devices', { local: true, cookie: true }));
await step('phone 4 after the change', async (s) => {
  const c = await ask(s, '/api/mobile/challenge', { method: 'POST', body: { deviceId: s.vars.id4 } });
  return ask(s, '/api/mobile/session', { method: 'POST', body: { deviceId: s.vars.id4, nonce: c.body?.data?.nonce, proof: P.proofForToken(s.vars.tok4, c.body?.data?.nonce) } });
});

// Left out on purpose: a computer pairing with a phone's code.
await step('code for a computer', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', local: true, cookie: true }), (s, r) => { s.vars.cc = r.body?.data?.code; });
await knownDiff('pair as a computer (computers are left out)', (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: s.vars.cc, label: 'Mac', platform: 'desktop' } }));

// The limiter: wrong codes until it blocks this address.
await relieve('before the limiter');
for (let i = 1; i <= 6; i++) await step(`wrong code ${i}`, (s) => ask(s, '/api/mobile/pair', { method: 'POST', body: { code: 'ZZZZZZZZZZ', label: 'x', platform: 'ios' } }));
await step('blocked: unpair', (s) => ask(s, '/api/mobile/unpair', { method: 'POST', body: {} }));
await step('blocked: the desktop still pairs', (s) => ask(s, '/api/mobile/pairing', { method: 'POST', local: true, cookie: true }));

console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match (${known} known differences shown)`);
process.exit(bad ? 1 : 0);
