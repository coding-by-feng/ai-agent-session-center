// plainHttpGate.ts — the main port serves plain HTTP only to this computer and to Tailscale (Dec 24 2026).
//
// The owner's decision: AASC offers no unencrypted access from the home network or the Internet. Allowed are
//   - plain HTTP from loopback (this computer, an ssh -L tunnel, Tailscale in userspace, a tunnel on this machine);
//   - plain HTTP from this machine to one of its own addresses (a browser here opening http://<lan>:<port>);
//   - plain HTTP from a Tailscale peer (WireGuard encrypts it): a peer in 100.64.0.0/10 or fd7a:115c:a1e0::/48 that
//     reached one of THIS machine's own Tailscale addresses. The second half matters: 100.64.0.0/10 is also carrier-
//     grade NAT, and a neighbour on such a LAN would otherwise pass;
//   - TLS from anywhere (the same-port certificate of lanTls.ts, trusted by its pin).
// Everything else gets a raw `426 Upgrade Required` before Express or the WebSocket upgrade sees a byte, and the
// connection ends. A session token that refused request carried in clear (an old client) is revoked: anyone on the
// way could have read it.
//
// The gate is its own 'connection' listener, separate from the TLS sniffer: with AASC_LAN_TLS=0 or a certificate
// that failed to load, plain HTTP from the LAN is still refused (fails closed); only TLS is then unavailable too.
// It must be installed BEFORE acceptTlsOnSamePort, so the sniffer hands it the decrypted socket of a TLS
// connection (`encrypted: true`) and the raw socket of a plain one. Only the main listener has it: the loopback
// companion (bindAddress.ts) and the remote-only listener (remoteListener.ts) bind 127.0.0.1 alone.
//
// AASC_ALLOW_PLAIN_LAN=1 skips it, for development only (index.ts logs that loudly). There is no UI setting.

import type { Server } from 'http';
import type { Socket } from 'net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'os';
import type { TailscaleStatus } from '../src/types/remoteAccess.js';
import { isTailnetAddress, TAILSCALE_INTERFACE } from './networkInfo.js';

export const TLS_REQUIRED_CODE = 'TLS_REQUIRED';
export const TLS_REQUIRED_MESSAGE = 'This AASC accepts only encrypted connections. Pair again, or use Tailscale.';
const TLS_REQUIRED_BODY = JSON.stringify({ code: TLS_REQUIRED_CODE, error: TLS_REQUIRED_MESSAGE });
/** The whole answer to a refused connection, byte for byte. */
export const TLS_REQUIRED_RESPONSE =
  'HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Type: application/json\r\n'
  + `Content-Length: ${Buffer.byteLength(TLS_REQUIRED_BODY)}\r\n\r\n${TLS_REQUIRED_BODY}`;

/** A refused connection that sends nothing for this long is closed without an answer. */
export const REFUSE_WAIT_MS = 10_000;
/** After the answer, a refused connection is closed at the latest this much later. */
const REFUSE_LINGER_MS = 5_000;
/** How long the set of this machine's Tailscale addresses is used before it is read again. */
export const OWN_TAILNET_MAX_AGE_MS = 30_000;

/** Lower case, without the IPv4-mapped prefix or an IPv6 zone. */
function normalize(address: string | undefined | null): string {
  const a = (address ?? '').trim().toLowerCase().replace(/%.*$/, '');
  return a.startsWith('::ffff:') && a.includes('.') ? a.slice(7) : a;
}

function isLoopback(address: string): boolean {
  return address === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address);
}

/**
 * Tunnel interfaces: utun (macOS), tailscale0 (Linux), "Tailscale" (Windows). Tailscale's own IPv6 prefix counts only on
 * one of these, never on a real NIC. An IPv4 counts before the probe answers only on an interface that is clearly
 * Tailscale's (TAILSCALE_INTERFACE): a macOS utun can be Cloudflare WARP's (100.96.0.0/12), and a real NIC's
 * 100.64.0.0/10 address is a carrier-grade NAT lease whose neighbours must not pass as Tailscale peers.
 */
const TUNNEL_INTERFACE = /^(utun|tailscale)/i;
/** How much of a refused connection's first bytes is searched for credentials sent in clear. */
const CREDENTIAL_SCAN_BYTES = 8192;

/** Tailscale's own IPv6 range, fd7a:115c:a1e0::/48. Its first three groups are always written out. */
function isTailscaleV6(address: string): boolean {
  const groups = address.split(':');
  return groups.length >= 3 && groups[0] === 'fd7a' && groups[1] === '115c' && groups[2] === 'a1e0';
}

/** A peer address Tailscale could have given: 100.64.0.0/10 or fd7a:115c:a1e0::/48 (mapped forms too). */
export function isTailscalePeerAddress(address: string | undefined | null): boolean {
  const a = normalize(address);
  return isTailnetAddress(a) || isTailscaleV6(a);
}

/**
 * May a connection between `remote` and this machine's `local` address carry plain HTTP? Loopback; this machine
 * reaching itself on one of its own addresses (a browser here opening http://<lan>:<port>: the bytes never leave
 * it, and a peer elsewhere can't complete a handshake from this machine's address); or a Tailscale peer on one of
 * this machine's own Tailscale addresses (read only for such a peer). Unknown or empty: no.
 */
export function mayUsePlainHttp(
  remote: string | undefined | null,
  local: string | undefined | null,
  ownTailnetAddresses: () => ReadonlySet<string>,
): boolean {
  const peer = normalize(remote);
  if (!peer) return false;
  if (isLoopback(peer)) return true;
  if (peer === normalize(local)) return true;
  if (!isTailscalePeerAddress(peer)) return false;
  return ownTailnetAddresses().has(normalize(local));
}

/**
 * The session tokens a request's first bytes carry in clear: the `auth_token` cookie, `Authorization: Bearer` and
 * `?token=` (authManager.ts extractToken's three places). Only the first CREDENTIAL_SCAN_BYTES are read.
 */
export function credentialsIn(chunk: Buffer): string[] {
  const text = chunk.subarray(0, CREDENTIAL_SCAN_BYTES).toString('latin1');
  const end = text.indexOf('\r\n\r\n');
  const lines = (end === -1 ? text : text.slice(0, end)).split('\r\n');
  const found = new Set<string>();
  const target = /^[A-Z]+ (\S+) HTTP\/1\.[01]$/.exec(lines[0] ?? '')?.[1];
  if (!target) return [];
  try {
    const query = new URL(target, 'http://x').searchParams.get('token');
    if (query) found.add(query);
  } catch {
    /* a target URL can't parse: no query token */
  }
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === 'cookie') {
      const cookie = /(?:^|;\s*)auth_token=([^;]+)/.exec(value)?.[1];
      if (cookie) found.add(cookie.trim());
    } else if (name === 'authorization' && /^bearer /i.test(value)) {
      const bearer = value.slice(7).trim();
      if (bearer) found.add(bearer);
    }
  }
  return [...found];
}

/**
 * What index.ts does with tokens a refused request carried in clear: revoke each (authManager revokeExposedToken), and
 * say so once at warn (then at debug), naming the address but never a token.
 */
export function createExposedTokenHandler(deps: {
  revoke: (token: string) => boolean;
  warn: (message: string) => void;
  debug: (message: string) => void;
}): (tokens: string[], remote: string) => void {
  let warned = false;
  return (tokens, remote) => {
    let ended = 0;
    for (const token of tokens) if (deps.revoke(token)) ended++;
    if (ended === 0) return;
    const message = `Ended ${ended} session(s) sent unencrypted from ${remote}: that device must pair again or connect over HTTPS or Tailscale`;
    if (warned) deps.debug(message);
    else deps.warn(message);
    warned = true;
  };
}

export function plainLanAllowedByEnv(env: NodeJS.ProcessEnv): boolean {
  return env.AASC_ALLOW_PLAIN_LAN === '1';
}

export interface PlainHttpGateOptions {
  /** This machine's Tailscale addresses (createOwnTailnetAddresses): synchronous and cached, never a process probe. */
  ownTailnetAddresses: () => ReadonlySet<string>;
  /** The connection's addresses. Default: the socket's own. A seam for tests, which have no LAN. */
  addressesOf?: (socket: Socket) => { remote: string | undefined; local: string | undefined };
  /** Told once per refused connection. */
  onRefused?: (remote: string) => void;
  /**
   * The session tokens a refused connection's first bytes carried in clear (an old client): anyone on the way could
   * read them, so index.ts revokes them. Never logged.
   */
  onCredentials?: (tokens: string[], remote: string) => void;
}

/** Answer the first bytes with the 426, then end; a connection that never sends anything is closed. */
function refuse(socket: Socket, onFirstBytes?: (chunk: Buffer) => void): void {
  // Nothing else listens on this socket: without this a reset would be an uncaught 'error'.
  socket.on('error', () => socket.destroy());
  const wait = setTimeout(() => socket.destroy(), REFUSE_WAIT_MS);
  let linger: ReturnType<typeof setTimeout> | null = null;
  socket.once('close', () => {
    clearTimeout(wait);
    if (linger) clearTimeout(linger);
  });
  socket.once('data', (chunk: Buffer) => {
    clearTimeout(wait);
    try {
      onFirstBytes?.(chunk);
    } catch {
      /* the answer goes out whatever the scan did */
    }
    // Kept reading (and discarding) after the answer: closing with unread bytes would reset the connection, and
    // the client could lose the answer.
    socket.end(TLS_REQUIRED_RESPONSE);
    socket.on('end', () => socket.destroy());
    linger = setTimeout(() => socket.destroy(), REFUSE_LINGER_MS);
  });
  socket.resume();
}

/**
 * Put the gate in front of every 'connection' listener `server` has now (the HTTP parser). Install it before
 * acceptTlsOnSamePort. Returns a function that puts the old listeners back.
 */
export function guardPlainHttp(server: Server, opts: PlainHttpGateOptions): () => void {
  const handlers = server.listeners('connection') as Array<(socket: Socket) => void>;
  const addressesOf = opts.addressesOf ?? ((socket: Socket) => ({ remote: socket.remoteAddress, local: socket.localAddress }));
  const gate = (socket: Socket): void => {
    const encrypted = (socket as Socket & { encrypted?: boolean }).encrypted === true;
    const { remote, local } = addressesOf(socket);
    if (encrypted || mayUsePlainHttp(remote, local, opts.ownTailnetAddresses)) {
      for (const handler of handlers) handler.call(server, socket);
      return;
    }
    const who = normalize(remote) || 'unknown';
    opts.onRefused?.(who);
    refuse(socket, opts.onCredentials ? (chunk) => {
      const tokens = credentialsIn(chunk);
      if (tokens.length > 0) opts.onCredentials!(tokens, who);
    } : undefined);
  };
  server.removeAllListeners('connection');
  server.on('connection', gate);
  return () => {
    server.off('connection', gate);
    for (const handler of handlers) server.on('connection', handler);
  };
}

export interface OwnTailnetDeps {
  /** The Tailscale probe (tailscaleStatus.ts): its CLI answer is the authority on this machine's IPv4. */
  probe?: { status(): Promise<TailscaleStatus> };
  /** Default: os.networkInterfaces. */
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  now?: () => number;
  maxAgeMs?: number;
}

/**
 * This machine's own Tailscale addresses, synchronously, for the gate. IPv4: the probe's address while it says
 * connected (none otherwise), and until its first answer the 100.64.0.0/10 addresses on interfaces that are clearly
 * Tailscale's (Linux tailscale0, Windows "Tailscale"; never a real NIC's carrier-grade NAT lease, nor a macOS utun,
 * which waits for the probe). IPv6: fd7a:115c:a1e0::/48 addresses on tunnel interfaces, a prefix only Tailscale uses. Read again after `maxAgeMs`;
 * the probe runs in the background (async execFile, its own cache), never on the connection's path. Call it once
 * at start so the probe has answered before the first connection.
 */
export function createOwnTailnetAddresses(deps: OwnTailnetDeps = {}): () => ReadonlySet<string> {
  const interfaces = deps.interfaces ?? networkInterfaces;
  const now = deps.now ?? Date.now;
  const maxAge = deps.maxAgeMs ?? OWN_TAILNET_MAX_AGE_MS;

  /** The probe's word on IPv4: null until it first answers. */
  let probedV4: string[] | null = null;
  let readAt = -Infinity;
  let current: ReadonlySet<string> = new Set();
  let probing = false;

  function scan(): { v4: string[]; v6: string[] } {
    const v4: string[] = [];
    const v6: string[] = [];
    let nets: NodeJS.Dict<NetworkInterfaceInfo[]>;
    try {
      nets = interfaces();
    } catch {
      return { v4, v6 };
    }
    for (const [name, list] of Object.entries(nets)) {
      for (const cfg of list ?? []) {
        if (cfg.internal) continue;
        const a = normalize(cfg.address);
        if (isTailnetAddress(a) && TAILSCALE_INTERFACE.test(name)) v4.push(a);
        else if (isTailscaleV6(a) && TUNNEL_INTERFACE.test(name)) v6.push(a);
      }
    }
    return { v4, v6 };
  }

  function rebuild(): void {
    const { v4, v6 } = scan();
    current = new Set([...(probedV4 ?? v4), ...v6]);
  }

  function askProbe(): void {
    if (!deps.probe || probing) return;
    probing = true;
    let answer: Promise<TailscaleStatus>;
    try {
      answer = deps.probe.status();
    } catch {
      probing = false;
      return;
    }
    answer
      .then((s) => {
        const address = normalize(s.address);
        probedV4 = s.state === 'connected' && isTailnetAddress(address) ? [address] : [];
        rebuild();
      })
      .catch(() => undefined)
      .finally(() => {
        probing = false;
      });
  }

  return () => {
    const t = now();
    const age = t - readAt;
    if (age < 0 || age >= maxAge) {
      readAt = t;
      rebuild();
      askProbe();
    }
    return current;
  };
}
