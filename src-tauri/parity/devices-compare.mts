// Pairing devices: Node's createDeviceAuth (server/mobile/deviceAuth.ts) and the pure helpers beside it against
// server/src/devices.rs, step by step on random runs. Both sides make their own random codes, tokens, ids and nonces;
// each is replaced by a handle in order of appearance (id1, tok1, …), and every later step uses that side's own
// value. Proofs are checked against what a phone computes from that side's token; a decoy must be stable for the
// same question. After every step the result, the callbacks fired (events) and the whole store are compared.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const [bin, cases, seed, root] = process.argv.slice(2);
const D = await import(`${root}/server/mobile/deviceAuth.ts`);
const LA = await import(`${root}/server/mobile/lanAdvertiser.ts`);
const PO = await import(`${root}/server/mobile/pairingOffer.ts`);
const MR = await import(`${root}/server/mobile/mobileRouter.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const hex = (n: number) => Array.from({ length: n }, () => '0123456789abcdef'[rnd(16)]).join('');

// ── Node's side: the store as SQLite keeps it (copies out, ORDER BY created_at, only the patchable columns). ──
const PATCHABLE = ['label', 'status', 'approvedAt', 'lastSeenAt', 'revokedAt', 'beCodeRef', 'beCodeRefMacBound'];
const rows: Record<string, unknown>[] = [];
const store = {
  insert: (r: Record<string, unknown>) => { rows.push({ ...r }); },
  get: (id: string) => { const r = rows.find((x) => x.id === id); return r ? { ...r } : null; },
  update: (id: string, p: Record<string, unknown>) => { const r = rows.find((x) => x.id === id); if (r) for (const k of Object.keys(p)) if (PATCHABLE.includes(k)) r[k] = p[k]; },
  listLive: () => rows.filter((r) => r.status !== 'revoked').map((r) => ({ ...r })).sort((a, b) => (a.createdAt as number) - (b.createdAt as number)),
  remove: (id: string) => { const i = rows.findIndex((x) => x.id === id); if (i >= 0) rows.splice(i, 1); },
};
let now = 1_800_000_000_000;
let epoch: string | null = null;
let events: unknown[] = [];
const auth = D.createDeviceAuth({
  store, now: () => now, credentialEpoch: () => epoch,
  onRevoked: (r: unknown) => events.push(['revoked', r]),
  onSignedOut: (r: unknown) => events.push(['signedOut', r]),
  onRemovedByOwner: (r: unknown, how: string) => events.push(['removedByOwner', r, how]),
});
// SQLite keeps half a surrogate pair as U+FFFD.
const sqliteText = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'string' ? x.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '�') : x)));
const asView = (r: Record<string, unknown> | null) => (r ? D.toView(r) : null);

function nodeStep(c: unknown[]): unknown {
  const [op, a, b, x, y] = c as [string, ...any[]];
  const at = (v: unknown) => { if (typeof v === 'number') now = v; };
  switch (op) {
    case 'epoch': epoch = a; return null;
    case 'insert': store.insert(a); return null;
    case 'code': at(x); try { return auth.createPairingCode(a ? { platform: a, autoApprove: b } : { autoApprove: b }); } catch (e) { if (e instanceof D.TooManyPairingCodesError) return 'too-many'; throw e; }
    case 'cancel': at(b); return auth.cancelPairingCode(a);
    case 'has': at(b); return auth.hasPairingCode(a);
    case 'count': at(a); return auth.openCodeCount();
    case 'redeem': { at(y); const r = auth.redeem({ code: a, label: b, platform: x }); return r ? { device: r.device, deviceToken: r.deviceToken } : null; }
    case 'challenge': at(b); return auth.createChallenge(a);
    case 'exchange': { at(c[4]); const r = auth.exchange(a, b, x); return r.ok ? { ok: true, device: r.device } : r; }
    case 'approve': at(b); return auth.approve(a);
    case 'twins': at(x); return auth.replaceTwins(a, b);
    case 'deny': at(b); return auth.deny(a);
    case 'revoke': at(b); return auth.revoke(a);
    case 'rename': return auth.rename(a, b);
    case 'signout': return auth.signOut(a);
    case 'unpair': at(c[4]); return auth.unpair(a, b, x);
    case 'list': at(a); return auth.list();
    case 'identify': { const p = auth.macProver(a, b); return { vouched: p.vouched, proof: p.over(x) }; }
    case 'paths': return auth.pathsProof(a, b, x, y);
    case 'tls': return auth.tlsProof(a, b, x);
    case 'holder': { at(b); const r = auth.backendCodeHolder(a); return r.ok ? { ok: true, device: r.device } : r; }
    case 'bind': return auth.bindBackendCode(a, b);
    case 'linked': return [...auth.linkedBackendCodeRefs()];
    case 'stale': at(a); return auth.revokeStaleCredentials();
    // cleanLabel isn't exported: its body, as in deviceAuth.ts.
    case 'label': return String(a).replace(/[\x00-\x1F\x7F-\x9F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    case 'sanitize': return D.sanitizeDeviceLabel(a);
    case 'norm': return D.normalizePairingCode(a);
    case 'instance': return LA.serviceInstanceName(a);
    case 'link': return MR.buildPairingLink(a, b);
    case 'offered': return PO.isPhonePairingOffered(a === null ? {} : { phonePairing: a }, b === null ? {} : { AASC_PHONE_PAIRING: b });
    case 'advertise': return LA.shouldAdvertise({ passwordEnabled: a, pairingOffered: b, activePhones: x });
  }
  throw new Error(`no step ${op}`);
}

// ── Rust's side, one line at a time. ──
const child = spawn(bin, { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
async function rustStep(c: unknown[]): Promise<{ r: unknown; ev: unknown[]; store: unknown[] }> {
  child.stdin!.write(`${JSON.stringify(c)}\n`);
  const { value } = await lines.next();
  return JSON.parse(value as string);
}

// ── Handles. ──
type Side = { values: Map<string, string>; names: Map<string, string>; counts: Record<string, number>; tokens: Map<string, string>; decoys: Map<string, string> };
const mkSide = (): Side => ({ values: new Map(), names: new Map(), counts: {}, tokens: new Map(), decoys: new Map() });
const sides = [mkSide(), mkSide()];
const register = (s: Side, kind: string, value: unknown) => {
  if (typeof value !== 'string' || s.names.has(value)) return;
  s.counts[kind] = (s.counts[kind] ?? 0) + 1;
  const name = `${kind}${s.counts[kind]}`;
  s.names.set(value, name);
  s.values.set(name, value);
};
const learn = (s: Side, r: any) => {
  if (!r || typeof r !== 'object') return;
  if (r.code && r.codeRef) { register(s, 'code', r.code); register(s, 'ref', r.codeRef); }
  if (r.nonce) register(s, 'nonce', r.nonce);
  if (r.device && r.deviceToken) {
    register(s, 'id', r.device.id); register(s, 'tok', r.deviceToken); register(s, 'hash', r.device.tokenHash); register(s, 'confirm', r.device.confirmCode);
    s.tokens.set(s.names.get(r.device.id)!, r.deviceToken);
  }
};
const named = (s: Side, v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'string' && s.names.has(x) ? s.names.get(x) : x)));
// A step's arguments name values by handle: "@id1" is this side's id1.
const resolve = (s: Side, v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'string' && x.startsWith('@') ? (s.values.get(x.slice(1)) ?? x.slice(1)) : x)));

// A proof, as a phone of that side would check it.
const proofName = (s: Side, step: unknown[], r: any): unknown => {
  const [op, a, b, x, y] = step as any[];
  const tokenOf = (id: string) => { const h = s.names.get(id); return h ? s.tokens.get(h) : undefined; };
  if (op === 'identify') {
    if (!r.vouched) {
      const key = `${a}|${b}|${x}`;
      const was = s.decoys.get(key);
      if (!was) s.decoys.set(key, r.proof);
      return { vouched: false, proof: !/^[0-9a-f]{64}$/.test(r.proof) ? r.proof : was === undefined || was === r.proof ? 'decoy' : 'DECOY-UNSTABLE' };
    }
    const right = [...s.tokens.values()].some((t) => D.proofForToken(t, `${D.MAC_PROOF_PREFIX}${b}:${x}`) === r.proof);
    return { vouched: true, proof: right ? 'proof-ok' : r.proof };
  }
  if (r === null) return null;
  const t = tokenOf(a);
  const expected = op === 'paths' ? `${D.PATHS_PROOF_PREFIX}${b}:${x ?? '-'}:${y}` : `${D.TLS_PROOF_PREFIX}${b}:${x}`;
  return t && D.proofForToken(t, expected) === r ? 'proof-ok' : r;
};

// ── The run. ──
const LABELS = ['iPhone', ' Kason’s  iPhone ', '', '\u0000\u0007', 'a\tb\nc', 'x'.repeat(79) + '😀', 'é'.repeat(100), 'Pixel 8', 'PIXEL 8 ', '﻿Name', '\u0085x\u0085', '名前のある電話'];
const ADDRS = ['192.168.4.2:3000', '[::1]:3000', '100.64.1.2:3000', ''];
const n = Number(cases);
let bad = 0, steps = 0;
const kinds: Record<string, number> = {};
const seen: Record<string, number> = {};
const handles = (k: string) => [...sides[0].values.keys()].filter((h) => h.startsWith(k));
// Recent handles most of the time: old ones are mostly used, expired or revoked.
const recent = <T,>(l: readonly T[]): T => (rnd(3) ? l[l.length - 1 - Math.min(rnd(3), l.length - 1)] : pick(l));
const someId = () => { const ids = handles('id'); return ids.length && rnd(8) ? `@${recent(ids)}` : pick([randomUUID(), 'not-a-uuid']); };
const someNonce = () => { const ns = handles('nonce'); return ns.length && rnd(6) ? `@${recent(ns)}` : pick(['A'.repeat(32), hex(48)]); };
/** The challenges asked so far: nonce handle → the id it was asked for. */
const asked: [string, string][] = [];
const signInPair = (): [string, string] => (asked.length && rnd(4) ? recent(asked).slice().reverse() as [string, string] : [someId(), someNonce()]);
const proofFor = (id: string, nonce: string, prefix = '') => ({ proofOf: [id, nonce, prefix] });
const accountRow = (): Record<string, unknown> => {
  const pending = rnd(2) === 0;
  return { id: randomUUID(), label: pick(['Studio', 'Air']), platform: pick(['desktop', 'ios']), tokenHash: hex(64), status: pending ? 'pending' : 'active', confirmCode: '123456', beCodeRef: null, beCodeRefMacBound: false, credentialEpoch: epoch, origin: 'account', accountEmail: 'a@b.c', accountPhoneId: pick(['be-1', 'be-2']), createdAt: now, approvedAt: pending ? null : now, lastSeenAt: null, revokedAt: null };
};

// A whole pairing now and then, each step built when it runs: pair, Allow, sign in, pair the same phone again,
// Allow it with `replaces`, identify, sign in, unpair.
const plan: (() => unknown[])[] = [];
const latest = (k: string) => `@${handles(k).at(-1)}`;
const flow = (label: string, platform: string): (() => unknown[])[] => {
  let first = '';
  const signIn = (): (() => unknown[])[] => [
    () => ['challenge', latest('id'), now],
    () => { const id = latest('id'), nonce = latest('nonce'); return ['exchange', id, nonce, proofFor(id, nonce), now]; },
  ];
  const pn = hex(64);
  return [
    () => ['code', null, false, now],
    () => ['redeem', { codeVariant: latest('code'), how: rnd(4) }, label, platform, now],
    () => { first = latest('id'); return ['approve', first, now]; },
    ...signIn(),
    () => ['code', null, false, now],
    () => ['redeem', { codeVariant: latest('code'), how: rnd(4) }, ` ${label.toUpperCase()} `, platform, now],
    () => ['approve', latest('id'), now],
    () => ['twins', latest('id'), [first, latest('id'), randomUUID()], now],
    () => ['identify', { tagOf: latest('id'), nonce: pn }, pn, pick(ADDRS)],
    () => ['paths', latest('id'), hex(64), pick([null, '100.101.102.103']), 3000],
    ...signIn(),
    () => ['challenge', latest('id'), now],
    () => { const id = latest('id'), nonce = latest('nonce'); return ['unpair', id, nonce, proofFor(id, nonce), now]; },
  ];
};

function makeStep(): unknown[] {
  const planned = plan.shift();
  if (planned) {
    now += pick([0, 1, 1000]);
    return planned();
  }
  if (rnd(40) === 0) plan.push(...flow(pick(['Pixel', 'iPhone', 'Kason’s Mac']), pick(['ios', 'android', 'desktop'])));
  // Mostly small steps, so codes and challenges are used while they live; now and then one across a limit.
  now += rnd(20) ? pick([0, 0, 1, 10, 1000, 5000]) : pick([59_999, 60_000, 60_001, 120_000, 599_999, 600_000, 600_001]);
  const k = rnd(100);
  if (k < 2) return ['epoch', pick([null, 'e1', 'e2'])];
  if (k < 4) return ['insert', accountRow()];
  if (k < 12) return ['code', pick([null, null, 'phone', 'desktop']), rnd(3) === 0, now];
  if (k < 14) return ['cancel', handles('ref').length && rnd(3) ? `@${pick(handles('ref'))}` : hex(32), now];
  if (k < 16) return ['has', `@${pick(handles('code').concat(['code0']))}`, now];
  if (k < 17) return ['count', now];
  if (k < 27) {
    const codes = handles('code');
    const raw = codes.length && rnd(5) ? `@${recent(codes)}` : pick(['ABCDEFGHJK', 'nope']);
    return ['redeem', { codeVariant: raw, how: rnd(4) }, pick(LABELS), pick(['ios', 'android', 'desktop']), now];
  }
  if (k < 37) return ['challenge', someId(), now];
  if (k < 50) { const [id, nonce] = signInPair(); return ['exchange', id, nonce, rnd(6) ? proofFor(id, nonce) : pick([hex(64), 'ZZ'.repeat(32), proofFor(id, someNonce())]), now]; }
  if (k < 58) return ['approve', someId(), now];
  if (k < 60) return ['twins', someId(), [someId(), someId(), someId()].slice(0, 1 + rnd(3)), now];
  if (k < 63) return ['deny', someId(), now];
  if (k < 65) return ['revoke', someId(), now];
  if (k < 67) return ['rename', someId(), pick(LABELS)];
  if (k < 69) return ['signout', someId()];
  if (k < 72) { const [id, nonce] = signInPair(); return ['unpair', id, nonce, rnd(4) ? proofFor(id, nonce) : hex(64), now]; }
  if (k < 76) return ['list', now];
  if (k < 81) { const pn = pick([hex(64), 'a'.repeat(64)]); const ids = handles('id'); return ['identify', ids.length && rnd(3) ? { tagOf: `@${pick(ids)}`, nonce: pn } : hex(64), pn, pick(ADDRS)]; }
  if (k < 84) return ['paths', someId(), hex(64), pick([null, '100.101.102.103']), pick([3000, 3001, 65535])];
  if (k < 86) return ['tls', someId(), hex(64), hex(64)];
  if (k < 88) return ['holder', someId(), now];
  if (k < 90) return ['bind', someId(), pick(['ref-a', 'ref-b', hex(16)])];
  if (k < 91) return ['linked'];
  if (k < 92) return ['stale', now];
  if (k < 94) return ['label', pick(LABELS) + pick(['', ' ', ' z'])];
  if (k < 95) return ['sanitize', pick(LABELS)];
  if (k < 96) return ['norm', pick(['ab-cd ef', 'straße', 'x　y', 'a﻿b', 'ı-i'])];
  if (k < 97) return ['instance', pick(LABELS) + pick(['', 'é'.repeat(40), '\u0001'])];
  if (k < 98) return ['link', { name: pick(LABELS), port: pick([3000, 443]), lan: pick([null, '192.168.1.2', '']), tailnet: pick([null, '100.1.2.3']), ...(rnd(2) ? { publicAddress: pick(['8.8.8.8', '']) } : {}), ...(rnd(2) ? { tlsFingerprint: hex(64) } : {}) }, pick(['ABCDEFGHJK', 'a b&c=d'])];
  if (k < 99) return ['offered', pick([null, true, false]), pick([null, '1', 'true', ' TRUE ', '0', 'false', 'yes', ''])];
  return ['advertise', rnd(2) === 0, rnd(2) === 0, rnd(3)];
}

// Resolve the generator's markers on one side: code variants, proofs and tags made with that side's token.
function concrete(s: Side, step: any[]): unknown[] {
  return step.map((v) => {
    if (v && typeof v === 'object' && 'codeVariant' in v) {
      const code = String(resolve(s, v.codeVariant));
      return [code, code.toLowerCase(), code.slice(0, 5) + '-' + code.slice(5), ` ${code.split('').join(' ')} `][v.how];
    }
    if (v && typeof v === 'object' && 'proofOf' in v) {
      const [id, nonce, prefix] = v.proofOf.map((p: string) => resolve(s, p));
      const t = s.tokens.get(s.names.get(id) ?? '');
      return t ? D.proofForToken(t, `${prefix}${nonce}`) : hex(64);
    }
    if (v && typeof v === 'object' && 'tagOf' in v) {
      const t = s.tokens.get(s.names.get(String(resolve(s, v.tagOf))) ?? '');
      return t ? D.proofForToken(t, `${D.WHO_TAG_PREFIX}${v.nonce}`) : hex(64);
    }
    return resolve(s, v);
  });
}

for (let i = 0; i < n; i++) {
  const step = makeStep();
  const [nc, rc] = [concrete(sides[0], step), concrete(sides[1], step)];
  events = [];
  let nr: unknown;
  try { nr = nodeStep(nc); } catch (e) { nr = { threw: String(e) }; }
  const nodeOut = { r: sqliteText(nr), ev: sqliteText(events), store: sqliteText(rows) };
  const rustOut = await rustStep(rc);
  learn(sides[0], nodeOut.r); learn(sides[1], rustOut.r);
  if (step[0] === 'insert') for (const s of sides) register(s, 'id', (step[1] as { id: string }).id);
  if (step[0] === 'challenge' && typeof step[1] === 'string' && step[1].startsWith('@')) asked.push([`@nonce${sides[0].counts.nonce}`, step[1]]);
  const op = step[0] as string;
  const fix = (s: Side, c: unknown[], o: any) => (['identify', 'paths', 'tls'].includes(op) ? { ...o, r: proofName(s, c, o.r) } : o);
  const a = JSON.stringify(named(sides[0], fix(sides[0], nc, nodeOut)));
  const b = JSON.stringify(named(sides[1], fix(sides[1], rc, rustOut)));
  steps++;
  kinds[op] = (kinds[op] ?? 0) + 1;
  // What the run reached, from Node's answers (a run that never signs in proves little).
  const nrr = nodeOut.r as any;
  const reached = (k: string, yes: boolean) => { if (yes) seen[k] = (seen[k] ?? 0) + 1; };
  reached('signed in', op === 'exchange' && nrr?.ok === true);
  reached('pending refused', op === 'exchange' && nrr?.reason === 'pending');
  reached('revoked refused', op === 'exchange' && nrr?.reason === 'revoked');
  reached('redeemed', op === 'redeem' && nrr !== null);
  reached('approved', op === 'approve' && nrr !== null);
  reached('vouched', op === 'identify' && nrr?.vouched === true);
  reached('paths proved', op === 'paths' && nrr !== null);
  reached('twin replaced', op === 'twins' && nrr?.replaced?.length > 0);
  reached('unpaired', op === 'unpair' && nrr === true);
  reached('swept or expired', (nodeOut.ev as any[]).some((e) => e[0] === 'revoked') && !['deny', 'revoke', 'unpair', 'stale', 'twins'].includes(op));
  reached('too many codes', nrr === 'too-many');
  if (a !== b) {
    bad++;
    if (bad <= 5) console.log(`DIFFER step ${i} ${JSON.stringify(step).slice(0, 300)}\n node ${a.slice(0, 1500)}\n rust ${b.slice(0, 1500)}`);
  }
}
child.stdin!.end();
const devices = handles('id').length;
console.log(bad ? `${bad} of ${steps} steps DIFFER` : `${steps} steps match (${devices} devices paired) ${JSON.stringify(kinds)}`);
console.log(`reached: ${JSON.stringify(seen)}`);
process.exit(bad ? 1 : 0);
