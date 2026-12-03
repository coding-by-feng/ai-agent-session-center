// Where other devices find this Mac: Node's networkInfo.ts (on made-up interface lists: os.networkInterfaces is
// replaced and the ESM exports synced), publicAddress.ts, the Tailscale probe (createTailscaleProbe with a made-up
// CLI and interface) and bindAddress.ts against server/src/network.rs.
import { spawnSync } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';

const [bin, cases, seed, root] = process.argv.slice(2);
const os = createRequire(import.meta.url)('os');
let fake: Record<string, { address: string; family: string; internal: boolean }[]> = {};
os.networkInterfaces = () => fake;
syncBuiltinESMExports();
const N = await import(`${root}/server/networkInfo.ts`);
const P = await import(`${root}/server/mobile/publicAddress.ts`);
const T = await import(`${root}/server/tailscaleStatus.ts`);
const B = await import(`${root}/server/bindAddress.ts`);

let state = Number(seed) >>> 0;
const rnd = (n: number): number => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
const pick = <T,>(l: readonly T[]): T => l[rnd(l.length)];
const NAMES = ['lo0', 'en0', 'en1', 'en5', 'eth0', 'wlan0', 'enp3s0', 'utun3', 'tailscale0', 'bridge100', 'docker0', 'br-1a2b', 'vmnet8', 'awdl0', 'zt0', 'wg0', 'llw0'];
const octet = () => pick(['0', '1', '10', '16', '31', '32', '64', '100', '127', '168', '169', '172', '192', '224', '254', '255', '256', '01', '']);
const ADDRS = ['192.168.4.2', '10.0.0.5', '172.16.0.1', '172.32.0.1', '169.254.1.1', '100.64.0.1', '100.127.255.255', '100.128.0.1', '8.8.8.8', '1.1.1.1', '127.0.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '010.0.0.1', '1.2.3', ' 8.8.8.8', '::1', 'fe80::1'];
const addr = () => (rnd(2) ? pick(ADDRS) : `${pick(['10', '100', '172', '192', '8', '1'])}.${octet()}.${octet()}.${octet()}`);

const cases_: unknown[][] = [];
const expect: unknown[] = [];
for (let i = 0; i < Number(cases); i++) {
  const k = rnd(5);
  if (k === 0) {
    const list: [string, string, boolean][] = Array.from({ length: rnd(7) }, () => { const name = pick(NAMES); return [name, addr(), name === 'lo0' || name === 'llw0']; });
    fake = {};
    for (const [name, address, internal] of list) (fake[name] ??= []).push({ address, family: 'IPv4', internal });
    // A v6 entry the picks must skip.
    if (rnd(3) === 0 && list.length) (fake[list[0][0]] ??= []).push({ address: '8.8.4.4', family: 'IPv6', internal: false });
    cases_.push(['picks', Object.entries(fake).flatMap(([name, l]) => l.filter((e) => e.family === 'IPv4').map((e) => [name, e.address, e.internal]))]);
    expect.push([N.getPairingLanIP(), N.getPublicInterfaceIP(), N.getTailnetIP()]);
  } else if (k === 1) {
    const a = addr();
    cases_.push(['class', a]);
    expect.push([N.isPrivateLanAddress(a), N.isTailnetAddress(a), N.isPublicAddress(a)]);
  } else if (k === 2) {
    const [e, c, f] = [pick([undefined, '', ' 8.8.8.8 ', '10.0.0.1', '9.9.9.9']), pick([undefined, '1.1.1.1', '', '100.64.0.1']), pick([null, '8.8.4.4', '192.168.1.1'])];
    cases_.push(['public', e ?? null, c ?? null, f]);
    expect.push(P.pairingPublicAddress(c === undefined ? {} : { publicAddress: c }, e === undefined ? {} : { AASC_PUBLIC_ADDRESS: e }, () => f));
  } else if (k === 3) {
    const ips = () => pick([[], ['100.64.0.1'], ['fd7a::1', '100.101.102.103'], [5, '100.70.0.1'], 'x', ['10.0.0.1']]);
    const status = pick([
      null, '', 'not json', ' ', '[]', '5',
      JSON.stringify({ BackendState: pick(['Running', 'NeedsLogin', 'NeedsMachineAuth', 'Stopped', 'Starting', 'NoState', 'Weird', '', 7]), TailscaleIPs: ips(), Self: pick([{ TailscaleIPs: ips() }, null, 'x', {}]) }),
      JSON.stringify({ Self: { TailscaleIPs: ips() } }),
    ]);
    const iface = pick([null, '100.80.0.1']);
    cases_.push(['tailscale', status, iface]);
    const probe = T.createTailscaleProbe({
      platform: 'darwin',
      exists: async (p: string) => status !== null && p === '/usr/local/bin/tailscale',
      run: async () => ({ stdout: status ?? '' }),
      interfaceAddress: () => iface,
    });
    const got = await probe.status();
    expect.push(['address', got.address]);
  } else {
    const env = pick([undefined, '', '  ', '127.0.0.1', ' 100.64.0.1 ', '0.0.0.0', '::', '::1', '0:0:0:0:0:0:0:0', 'fe80::1%en0', '::ffff:1.2.3.4', '1.2.3.04', 'localhost', '256.1.1.1', '2001:db8::1']);
    const cfg = pick([undefined, null, '', '10.0.0.1', 5, true, '::', ' 192.168.1.9 ']);
    cases_.push(['bind', env ?? null, cfg ?? null]);
    try {
      const ok = B.resolveBindAddress(env, cfg);
      expect.push({ companion: B.needsLoopbackCompanion(ok), ok });
    } catch (e) {
      expect.push({ error: (e as Error).message });
    }
  }
}
const run = spawnSync(bin, { input: cases_.map((c) => JSON.stringify(c)).join('\n') + '\n', maxBuffer: 1 << 30, encoding: 'utf8' });
const got = run.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
let bad = 0;
const kinds: Record<string, number> = {};
for (const [i, c] of cases_.entries()) {
  let r = got[i];
  if (c[0] === 'tailscale') r = ['address', (r as unknown[])[1]];
  kinds[c[0] as string] = (kinds[c[0] as string] ?? 0) + 1;
  if (JSON.stringify(r) !== JSON.stringify(expect[i])) {
    bad++;
    if (bad <= 8) console.log(`DIFFER ${JSON.stringify(c).slice(0, 300)}\n node ${JSON.stringify(expect[i])}\n rust ${JSON.stringify(r)}`);
  }
}
const seen: Record<string, number> = {};
const count = (k: string, yes: unknown) => { if (yes) seen[k] = (seen[k] ?? 0) + 1; };
for (const [i, c] of cases_.entries()) {
  const e = expect[i] as any;
  if (c[0] === 'picks') { count('lan found', e[0]); count('public found', e[1]); count('tailnet found', e[2]); }
  if (c[0] === 'tailscale') count('tailscale address', e[1]);
  if (c[0] === 'public') count('public address', e);
  if (c[0] === 'bind') { count('bind refused', e.error); count('bind accepted', e.ok); count('companion', e.companion); }
  if (c[0] === 'class') { count('private', e[0]); count('tailnet', e[1]); count('public', e[2]); }
}
console.log(bad ? `${bad} DIFFER` : `${cases_.length} match ${JSON.stringify(kinds)}`);
console.log(`reached: ${JSON.stringify(seen)}`);
process.exit(bad ? 1 : 0);
