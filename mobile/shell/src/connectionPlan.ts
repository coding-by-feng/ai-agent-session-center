// connectionPlan.ts — which address to reach the Mac on, in what order (AASC-17).
//
// Tailscale is encrypted end to end (WireGuard) and works anywhere; the home
// network is faster, opt-in per server, and https://<lan> trusted by the Mac's TLS
// pin alone in the native layer (Nov 28 2026). Dec 24 2026 (encrypted-only): a Mac
// refuses plain HTTP from the LAN (426 TLS_REQUIRED), so a row without a pin has no
// home-network path at all: Tailscale, or pair again. Tailscale stays http (WireGuard).
import { isFingerprint, isPrivateLanAddress, isTailnetAddress } from './pairingLink.js';

export type PathKind = 'lan' | 'tailnet';

export interface PairedServer {
  id: string;
  name: string;
  port: number;
  lan: string | null;
  tailnet: string | null;
  /** The user allowed home-network connections to this Mac (used only with a pin: https). */
  lanAllowed: boolean;
  /** This Mac's backend device id from the pairing link (`md`), which every push it sends carries. */
  backendDeviceId?: string | null;
  /** The Mac's home-network TLS pin (QR, key-proved /paths, account directory or sealed enroll answer); absent: no home path. */
  tlsFingerprint?: string | null;
}

export interface Candidate {
  kind: PathKind;
  origin: string;
  encrypted: boolean;
}

/**
 * The pin for each https origin the phone is about to dial, for the native request (platform/capacitor.ts). Only
 * dialling writes it (`candidates`, `pinOrigin`); what merely lists or checks paths reads `plannedPaths`, which writes
 * nothing. The Mac dialled last at an origin owns its entry, and a forgotten Mac's pin goes (`dropPin`). Two Macs at
 * one address dialled at the same moment (two networks using the same range) can still cross: a request with the
 * wrong pin fails its handshake, it never trusts the wrong Mac (availability only).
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

/**
 * `https://<host>:<port>`, with `fp` noted as its pin for the native request. Every home-network address the phone
 * dials goes through here with the pin of the Mac it is looking for (that Mac's identity, not whatever origin it was
 * once saved at): a rescan's or an enroll's candidates, the offer probe, the Online dot.
 */
export function pinOrigin(host: string, port: number, fp: string): string {
  const origin = `https://${host}:${port}`;
  PINS.set(origin, fp);
  return origin;
}

/** Forget every origin pinned to `fp` (a forgotten Mac's): its handshakes are no longer this phone's to make. */
export function dropPin(fp: string): void {
  for (const [origin, pin] of PINS) if (pin === fp) PINS.delete(origin);
}

/** The home network is allowed for this Mac but unusable: the phone holds no pin for it (a QR from before Nov 28 2026). */
export function lanNeedsPin(server: Pick<PairedServer, 'lan' | 'lanAllowed' | 'tlsFingerprint'>): boolean {
  return server.lanAllowed && isPrivateLanAddress(server.lan) && !isFingerprint(server.tlsFingerprint);
}

/** The paths to `server`, in the order to try them, without touching the pin table: for lists, guards and checks. */
export function plannedPaths(server: PairedServer): Candidate[] {
  const out: Candidate[] = [];
  // At home the LAN answers first; elsewhere it simply fails its probe. Never without a pin (encrypted-only).
  if (server.lanAllowed && isPrivateLanAddress(server.lan) && isFingerprint(server.tlsFingerprint)) {
    out.push({ kind: 'lan', origin: `https://${server.lan}:${server.port}`, encrypted: true });
  }
  if (isTailnetAddress(server.tailnet)) {
    out.push({ kind: 'tailnet', origin: `http://${server.tailnet}:${server.port}`, encrypted: true });
  }
  return out;
}

/** The paths to dial for `server` (plannedPaths), with its pin noted for the https one. */
export function candidates(server: PairedServer): Candidate[] {
  const out = plannedPaths(server);
  if (out[0]?.kind === 'lan' && isFingerprint(server.tlsFingerprint)) pinOrigin(server.lan!, server.port, server.tlsFingerprint);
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
 * Tailscale address and port of a paired server, never to any other host, so a link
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
  return servers.some((s) => plannedPaths(s).some((c) => new URL(c.origin).origin === parsed.origin));
}
