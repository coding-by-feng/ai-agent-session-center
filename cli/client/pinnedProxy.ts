/**
 * `aasc open` for a server reached by its TLS pin (security review, Dec 24 2026).
 *
 * A browser has no pin: shown the server's self-signed certificate, it asks the person to click past a warning, and a
 * look-alike on the same network could collect the dashboard password that way. So a pinned server is never opened
 * in a browser directly. Instead a proxy listens on 127.0.0.1 only, the way the SSH mode's tunnel does, and every
 * connection to it is a fresh TLS connection checked against the pin (connectPinned) before one byte of the browser's
 * request is passed on. A wrong certificate closes the browser's connection with nothing sent.
 *
 * Bytes are passed through unchanged (HTTP and WebSocket upgrades alike), so the browser's Host and Origin both name
 * 127.0.0.1:<port> and agree, which the server's WebSocket origin check wants.
 */
import { createServer, type AddressInfo, type Socket } from 'net';
import { connectPinned } from '../../electron/remote/pinnedTransport.js';
import { CliError, EXIT } from './exitCodes.js';
import type { Connection } from './connect.js';

export interface PinnedProxyTarget {
  host: string;
  port: number;
  pin: string;
}

export interface PinnedProxy {
  address: string;
  port: number;
  close(): Promise<void>;
}

export type BrowserPlan =
  | { kind: 'direct'; url: string }
  | { kind: 'proxy'; host: string; port: number; pin: string };

/** `[::1]` → `::1`, as tls.connect wants it. */
const bareHost = (host: string): string => (host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host);

/**
 * How `aasc open` shows a signed-in connection: plain http (Tailscale, or the SSH tunnel's own loopback) directly; a
 * pinned https address through the proxy; an https address with no pin never.
 */
export function browserPlan(conn: Pick<Connection, 'auth' | 'pin'>): BrowserPlan {
  const url = new URL(conn.auth.origin);
  if (url.protocol === 'http:') return { kind: 'direct', url: `${url.origin}/` };
  if (url.protocol === 'https:' && conn.pin) {
    return { kind: 'proxy', host: bareHost(url.hostname), port: Number(url.port || 443), pin: conn.pin };
  }
  throw new CliError(EXIT.NOT_SECURE, 'aasc won’t open an HTTPS address it can’t check in a browser. Pair again with a new link.');
}

/** A proxy on 127.0.0.1 (a free port) whose every connection goes to `target` over a pin-checked TLS socket. */
export function openPinnedProxy(target: PinnedProxyTarget): Promise<PinnedProxy> {
  const open = new Set<Socket>();
  const server = createServer((client) => {
    open.add(client);
    client.on('close', () => open.delete(client));
    client.on('error', () => client.destroy());
    // Hold what the browser sends until the pin is checked: nothing goes to an unchecked certificate.
    client.pause();
    connectPinned(target.host, target.port, target.pin).then((upstream) => {
      open.add(upstream);
      upstream.on('close', () => { open.delete(upstream); client.destroy(); });
      upstream.on('error', () => upstream.destroy());
      client.on('close', () => upstream.destroy());
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    }, () => client.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        address: addr.address,
        port: addr.port,
        close: () => new Promise<void>((done) => {
          for (const s of open) s.destroy();
          server.close(() => done());
        }),
      });
    });
  });
}
