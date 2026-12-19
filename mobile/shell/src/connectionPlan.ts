// connectionPlan.ts — which address to reach the Mac on, in what order (AASC-17).
//
// Tailscale is encrypted end to end (WireGuard) and works anywhere; the home
// network is faster, opt-in per server, and plain HTTP unless the phone holds the
// Mac's TLS pin (Nov 28 2026): then it is https://<lan>, trusted by that pin alone
// in the native layer, and shown as encrypted. Tailscale stays http (WireGuard).
import { isFingerprint, isPrivateLanAddress, isTailnetAddress } from './pairingLink.js';

export type PathKind = 'lan' | 'tailnet';

export interface PairedServer {
  id: string;
  name: string;
  port: number;
  lan: string | null;
  tailnet: string | null;
  /** The user allowed unencrypted home-network connections to this Mac. */
  lanAllowed: boolean;
  /** This Mac's backend device id from the pairing link (`md`), which every push it sends carries. */
  backendDeviceId?: string | null;
  /** The Mac's home-network TLS pin, from the QR or a key-proved /paths answer; absent or null: plain HTTP. */
  tlsFingerprint?: string | null;
}

export interface Candidate {
  kind: PathKind;
  origin: string;
  encrypted: boolean;
}

/**
 * The pin for each https origin a candidate named, for the native request (platform/capacitor.ts). Filled here, so
 * any path the plan builds can be dialled, a pairing's draft row included. Two rows at one address with different
 * pins leave the later one: a request with the wrong pin fails its handshake, it never trusts the wrong Mac.
 */
const PINS = new Map<string, string>();

/** The pin for `url`'s origin, when a candidate named it as https. */
export function pinFor(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? PINS.get(u.origin) ?? null : null;
  } catch {
    return null;
  }
}

export function candidates(server: PairedServer): Candidate[] {
  const out: Candidate[] = [];
  // At home the LAN answers first; elsewhere it simply fails its probe.
  if (server.lanAllowed && isPrivateLanAddress(server.lan)) {
    if (isFingerprint(server.tlsFingerprint)) {
      const origin = `https://${server.lan}:${server.port}`;
      PINS.set(origin, server.tlsFingerprint);
      out.push({ kind: 'lan', origin, encrypted: true });
    } else {
      out.push({ kind: 'lan', origin: `http://${server.lan}:${server.port}`, encrypted: false });
    }
  }
  if (isTailnetAddress(server.tailnet)) {
    out.push({ kind: 'tailnet', origin: `http://${server.tailnet}:${server.port}`, encrypted: true });
  }
  return out;
}

/**
 * How long a path that answered waits for an earlier one in the list (the home network) that has not answered
 * yet. On the same Wi-Fi the Mac answers in tens of milliseconds; a phone away from home gives up on it this soon.
 */
export const LAN_GRACE_MS = 1_500;
/**
 * Dec 19 2026 (plan C2): the wait when the path that answered is the one that worked last time. Short, not zero: a
 * phone back home still finds its Wi-Fi Mac (tens of milliseconds) before settling for a relayed Tailscale link.
 */
export const LAST_GOOD_GRACE_MS = 300;

/**
 * Probe every path at once; the earliest in the list that answers wins. A later one that answered first waits
 * up to LAN_GRACE_MS for the earlier ones (Nov 10 2026: a phone at home opened its Mac over a relayed Tailscale
 * link and sat on "Loading..."). `onTry` names the path it is waiting on, each time that changes. `probe` owns
 * its own timeout; a throw counts as no answer.
 */
export function pickPreferred(
  list: Candidate[],
  probe: (origin: string) => Promise<boolean>,
  onTry?: (c: Candidate) => void,
  lastGood?: Candidate['kind'] | null,
): Promise<Candidate | null> {
  if (list.length === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    const answers: Array<boolean | undefined> = list.map(() => undefined);
    let done = false;
    let grace: ReturnType<typeof setTimeout> | null = null;
    let named = -1;
    const finish = (picked: Candidate | null) => {
      if (done) return;
      done = true;
      if (grace) clearTimeout(grace);
      resolve(picked);
    };
    const firstAnswered = () => list[answers.findIndex((a) => a === true)] ?? null;
    const settle = () => {
      const lead = answers.findIndex((a) => a !== false);
      if (lead === -1) return finish(null);
      if (answers[lead] === true) return finish(list[lead]);
      if (lead !== named) {
        named = lead;
        onTry?.(list[lead]);
      }
      if (grace === null && answers.some((a) => a === true)) {
        const wait = firstAnswered()?.kind === lastGood ? LAST_GOOD_GRACE_MS : LAN_GRACE_MS;
        grace = setTimeout(() => finish(firstAnswered()), wait);
      }
    };
    settle();
    list.forEach((candidate, i) => {
      const answer = (async () => probe(candidate.origin))().then((ok) => ok === true, () => false);
      void answer.then((ok) => {
        answers[i] = ok;
        settle();
      });
    });
  });
}

/** Probe in order; the first that answers wins. `probe` owns its own timeout. */
export async function pickReachable(
  list: Candidate[],
  probe: (origin: string) => Promise<boolean>,
): Promise<Candidate | null> {
  for (const candidate of list) {
    try {
      if (await probe(candidate.origin)) return candidate;
    } catch {
      /* unreachable: try the next path */
    }
  }
  return null;
}

/**
 * The shell's navigation guard. Plain HTTP is allowed only to the exact
 * addresses and port of a paired server, never to any other host, so a link
 * in the loaded UI can't lead the WebView to an unencrypted foreign page.
 */
export function isAllowedNavigation(url: string, servers: PairedServer[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:' && /(?:^|\.)aasc\.work$/.test(parsed.hostname)) return true;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // A paired Mac's path, scheme included: http://<lan> is not navigable once that Mac's home network is https.
  return servers.some((s) => candidates(s).some((c) => new URL(c.origin).origin === parsed.origin));
}
