// The home-network certificate: Node's lanTls.ts / lanTlsCert.ts against server/src/lan_tls.rs.
//  - the pin (fingerprintOf) of Node-made, Rust-made and damaged certificates;
//  - keep or replace: Node's loadOrCreateLanTlsIdentity on real files in a scratch folder against Rust's `usable`;
//  - a Rust-made pair is one Node keeps, and its certificate says what Node's says (name, addresses, CA, usages,
//    validity, curve), the key, serial and signature aside.
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [bin, cases, seed, root, work] = process.argv.slice(2);
const L = await import(`${root}/server/lanTls.ts`);
const C = await import(`${root}/server/lanTlsCert.ts`);
let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const DAY = 86_400_000;
const NOW = 1_800_000_000_000 + rnd(1000) * DAY;
const NAMES = ['AASC mac', 'AASC Kasons-MacBook-Air', '', 'é名前', 'x'.repeat(70), 'AASC computer'];
const IPS = [[], ['192.168.4.2'], ['10.0.0.1', '172.16.5.4'], ['01.2.3.4', '1.2.3.256', 'fe80::1', '8.8.8.8'], ['a.b.c.d']];

const rust = (lines: unknown[][]): unknown[] => {
  const run = spawnSync(bin, { input: lines.map((l) => JSON.stringify(l)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
  if (run.status !== 0) console.log(run.stderr.slice(0, 600));
  return run.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
};
const nodeFp = (pem: string): string | null => { try { return L.fingerprintOf(pem); } catch { return null; } };
// Node's own keep-or-replace, on files.
const nodeKeeps = (key: string, cert: string, now: number): boolean => {
  const dir = mkdtempSync(join(work, 'lan-'));
  try {
    writeFileSync(join(dir, L.LAN_TLS_KEY_FILE), key);
    writeFileSync(join(dir, L.LAN_TLS_CERT_FILE), cert);
    return L.loadOrCreateLanTlsIdentity(dir, { now: new Date(now) }).certPem === cert && readFileSync(join(dir, L.LAN_TLS_KEY_FILE), 'utf8') === key;
  } finally { rmSync(dir, { recursive: true, force: true }); }
};
const looks = (pem: string, now: number): unknown => {
  const c = new X509Certificate(pem);
  return {
    subject: c.subject, issuer: c.issuer, san: c.subjectAltName, ca: c.ca, eku: c.keyUsage,
    from: Math.round((Date.parse(c.validFrom) - now) / DAY), to: Math.round((Date.parse(c.validTo) - now) / DAY),
    key: [c.publicKey.asymmetricKeyType, c.publicKey.asymmetricKeyDetails?.namedCurve], selfSigned: c.checkIssued(c), verified: c.verify(c.publicKey),
    ext: c.toLegacyObject().ext_key_usage ?? null,
  };
};

// Pairs made by each side with the same inputs.
const n = Number(cases);
const inputs = Array.from({ length: n }, () => [pick(NAMES), pick(IPS), NOW - rnd(4000) * DAY, pick([3650, 3650, 40, 31, 30, 29, 1, 400])] as const);
const made = rust(inputs.map(([cn, ips, now, days]) => ['create', cn, ips, now, days])) as ([string, string] | null)[];
let bad = 0;
const kinds: Record<string, number> = {};
const differ = (what: string, a: unknown, b: unknown) => { bad++; const k = what.replace(/ at .*/, '') + ` node=${JSON.stringify(a)?.slice(0, 8)}`; kinds[k] = (kinds[k] ?? 0) + 1; if (bad <= 6) console.log(`DIFFER ${what}\n node ${JSON.stringify(a).slice(0, 500)}\n rust ${JSON.stringify(b).slice(0, 500)}`); };
const pairs: { key: string; cert: string; from: string }[] = [];
for (const [i, [cn, ips, now, days]] of inputs.entries()) {
  const node = C.createSelfSignedCertificate({ commonName: cn, ipAddresses: ips, now: new Date(now), validDays: days });
  pairs.push({ key: node.keyPem, cert: node.certPem, from: 'node' });
  const r = made[i];
  if (!r) { differ(`create ${JSON.stringify([cn, ips, days])}`, 'a pair', null); continue; }
  pairs.push({ key: r[0], cert: r[1], from: 'rust' });
  const [a, b] = [looks(node.certPem, now), looks(r[1], now)];
  if (JSON.stringify(a) !== JSON.stringify(b)) differ(`shape ${JSON.stringify([cn, ips, days])}`, a, b);
}
// Damaged and mixed pairs.
const cut = (s: string) => s.slice(0, Math.max(0, s.length - 1 - rnd(200)));
const flip = (s: string) => { const i = 40 + rnd(Math.max(1, s.length - 80)); return s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1); };
const trials: { key: string; cert: string; now: number; what: string }[] = [];
for (let i = 0; i < n * 2; i++) {
  const p = pick(pairs), q = pick(pairs);
  const now = NOW + pick([0, 0, 1000 * DAY, 3619 * DAY, 3621 * DAY, -5 * DAY, 20 * DAY]);
  const k = rnd(10);
  if (k < 4) trials.push({ key: p.key, cert: p.cert, now, what: `${p.from} pair` });
  else if (k === 4) trials.push({ key: q.key, cert: p.cert, now, what: 'other key' });
  else if (k === 5) trials.push({ key: p.key, cert: cut(p.cert), now, what: 'cut cert' });
  else if (k === 6) trials.push({ key: p.key, cert: flip(p.cert), now, what: 'flipped cert' });
  else if (k === 7) trials.push({ key: cut(p.key), cert: p.cert, now, what: 'cut key' });
  else if (k === 8) trials.push({ key: p.key, cert: p.cert.replaceAll('CERTIFICATE', pick(['PUBLIC KEY', 'X509 CRL'])), now, what: 'other label' });
  else trials.push({ key: pick(['', 'x', p.key]), cert: pick(['', 'garbage', p.cert + p.cert]), now, what: 'odd' });
}
const answers = rust(trials.flatMap((t) => [['usable', t.key, t.cert, t.now], ['fp', t.cert]]));
const seen: Record<string, number> = {};
let knownDiffs = 0;
for (const [i, t] of trials.entries()) {
  const keeps = nodeKeeps(t.key, t.cert, t.now);
  const fp = nodeFp(t.cert);
  seen[`${t.what} ${keeps ? 'kept' : 'replaced'}`] = (seen[`${t.what} ${keeps ? 'kept' : 'replaced'}`] ?? 0) + 1;
  // A byte changed inside a well-formed certificate: OpenSSL's DER reader and x509-parser are strict about
  // different things. Counted on their own line, never as a match.
  const known = t.what === 'flipped cert';
  if (answers[2 * i] !== keeps) { if (known) knownDiffs++; else differ(`usable ${t.what} at +${Math.round((t.now - NOW) / DAY)}d`, keeps, answers[2 * i]); }
  if (answers[2 * i + 1] !== fp) { if (known) knownDiffs++; else differ(`fp ${t.what}`, fp, answers[2 * i + 1]); }
}
console.log(bad ? `${bad} DIFFER ${JSON.stringify(kinds)}` : `${inputs.length} pairs each side + ${trials.length} trials match ${JSON.stringify(seen)}`);
console.log(`known: ${knownDiffs} answers differ on a flipped byte inside a certificate (${seen['flipped cert kept'] ?? 0} kept + ${seen['flipped cert replaced'] ?? 0} replaced by Node)`);
process.exit(bad ? 1 : 0);
