// lanTls.ts — HTTPS on the home network, on the same port as plain HTTP (Nov 28 2026).
//
// A phone on the home network used to reach this Mac over plain `http://<lan>:<port>`: anyone on the Wi-Fi could
// read the session token, prompts and terminal output. Now the same port also speaks TLS with a self-signed
// certificate (lanTlsCert.ts). A phone trusts it by its SHA-256 pin, which it gets from the pairing QR (`fp=`) or
// from a `/paths` answer proved with its own key (mobileRouter.ts), never from the network on its own.
//
// Same port, so nothing else moves: the first byte of each connection says which it is (0x16 opens a TLS
// handshake; no HTTP request starts with it). Old phones, browsers, the desktop app and the hook script keep
// using plain HTTP exactly as before. The certificate and key live beside the other settings and are kept for
// years: a new certificate is a new pin, and every phone would fall back to plain HTTP until it learns it.

import { createHash, createPrivateKey, X509Certificate } from 'crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import type { Server } from 'http';
import { join } from 'path';
import type { Socket } from 'net';
import { Duplex } from 'stream';
import { createSecureContext, TLSSocket } from 'tls';
import { createSelfSignedCertificate } from './lanTlsCert.js';
import log from './logger.js';

export const LAN_TLS_KEY_FILE = 'lan-tls-key.pem';
export const LAN_TLS_CERT_FILE = 'lan-tls-cert.pem';
/** A certificate this close to its end is replaced at the next start. */
const RENEW_BEFORE_MS = 30 * 86_400_000;
/** A connection that sends nothing for this long, before its first byte, is closed. */
export const FIRST_BYTE_TIMEOUT_MS = 30_000;
const TLS_HANDSHAKE = 0x16;

export interface LanTlsIdentity {
  keyPem: string;
  certPem: string;
  /** SHA-256 of the certificate's DER bytes, 64 lowercase hex: the phone's pin. */
  fingerprint: string;
}

export const FINGERPRINT_RE = /^[0-9a-f]{64}$/;

/**
 * Did this connection arrive over TLS? True for the decrypted socket acceptTlsOnSamePort hands the HTTP parser (a
 * TLSSocket), never for plain HTTP. Peer control and project transfer count it as encrypted, beside Tailscale.
 */
export function isEncryptedSocket(socket: unknown): boolean {
  return typeof socket === 'object' && socket !== null && (socket as { encrypted?: unknown }).encrypted === true;
}

export function fingerprintOf(certPem: string): string {
  return createHash('sha256').update(new X509Certificate(certPem).raw).digest('hex');
}

function usable(keyPem: string, certPem: string, now: Date): boolean {
  try {
    const cert = new X509Certificate(certPem);
    if (new Date(cert.validTo).getTime() - now.getTime() < RENEW_BEFORE_MS) return false;
    return cert.checkPrivateKey(createPrivateKey(keyPem));
  } catch {
    return false;
  }
}

function writeAtomic(path: string, body: string, mode: number): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, body, { mode });
  renameSync(tmp, path);
  try {
    chmodSync(path, mode); // rename keeps the temp file's mode; this covers a umask that widened it
  } catch {
    /* Windows: modes don't apply */
  }
}

/** The saved identity, or a new one written to `dir` when there is none, it is damaged, or it is about to end. */
export function loadOrCreateLanTlsIdentity(dir: string, opts: { name?: string; ipAddresses?: string[]; now?: Date } = {}): LanTlsIdentity {
  const now = opts.now ?? new Date();
  const keyPath = join(dir, LAN_TLS_KEY_FILE);
  const certPath = join(dir, LAN_TLS_CERT_FILE);
  if (existsSync(keyPath) && existsSync(certPath)) {
    const keyPem = readFileSync(keyPath, 'utf8');
    const certPem = readFileSync(certPath, 'utf8');
    if (usable(keyPem, certPem, now)) return { keyPem, certPem, fingerprint: fingerprintOf(certPem) };
    log.warn('lan-tls', 'Saved home-network certificate is unusable or ending; making a new one (phones relearn the pin)');
  }
  mkdirSync(dir, { recursive: true });
  const made = createSelfSignedCertificate({ commonName: `AASC ${opts.name ?? 'computer'}`, ipAddresses: opts.ipAddresses, now });
  writeAtomic(keyPath, made.keyPem, 0o600);
  writeAtomic(certPath, made.certPem, 0o644);
  return { keyPem: made.keyPem, certPem: made.certPem, fingerprint: fingerprintOf(made.certPem) };
}

/**
 * The TLS layer reads and writes the raw socket through this JS stream instead of taking over its C++ handle
 * (Node's fast path for a net.Socket). Taken over, the raw socket never emits 'close', so the server's
 * connection count never comes down and `server.close()` waits forever (seen in testing, Nov 28 2026). Through
 * the stream the raw socket stays the server's own: it closes, and is counted, like any plain connection.
 */
function streamOver(raw: Socket): Duplex {
  const stream = new Duplex({
    read() {
      raw.resume();
    },
    write(chunk: Buffer, _enc, done) {
      raw.write(chunk, done);
    },
    final(done) {
      raw.end();
      done();
    },
    destroy(err, done) {
      raw.destroy();
      done(err);
    },
  });
  raw.on('data', (chunk: Buffer) => {
    if (!stream.push(chunk)) raw.pause();
  });
  raw.on('end', () => stream.push(null));
  raw.on('close', () => stream.destroy());
  raw.on('error', () => stream.destroy()); // 'close' follows; the TLS socket reports it
  return stream;
}

/** The raw socket's addresses, which a TLS socket over a JS stream doesn't have: isLocalRequest and rate limits read them. */
const ADDRESS_FIELDS = ['remoteAddress', 'remotePort', 'remoteFamily', 'localAddress', 'localPort'] as const;

/**
 * Make `server` (an http.Server) also accept TLS on its own port. Every listener it had for 'connection' (the
 * HTTP parser and anything added before this call) then gets the decrypted socket for a TLS connection and the
 * plain socket otherwise; 'request' and 'upgrade' (the WebSocket server) see no difference except
 * `req.socket.encrypted`. Returns a function that puts the old listeners back.
 */
export function acceptTlsOnSamePort(server: Server, identity: Pick<LanTlsIdentity, 'keyPem' | 'certPem'>): () => void {
  const secureContext = createSecureContext({ key: identity.keyPem, cert: identity.certPem });
  const handlers = server.listeners('connection') as Array<(socket: Socket) => void>;
  const toHttp = (socket: Socket): void => {
    for (const handler of handlers) handler.call(server, socket);
  };

  const startTls = (raw: Socket): void => {
    const tls = new TLSSocket(streamOver(raw), { isServer: true, secureContext, ALPNProtocols: ['http/1.1'] });
    for (const field of ADDRESS_FIELDS) Object.defineProperty(tls, field, { get: () => raw[field] });
    let secured = false;
    // A handshake that never finishes (one 0x16 byte, then silence) would hold the socket for good: no HTTP timeout
    // applies before 'secure', and every device but this one now has to come through here.
    const handshakeTimer = setTimeout(() => raw.destroy(), FIRST_BYTE_TIMEOUT_MS);
    raw.once('close', () => clearTimeout(handshakeTimer));
    tls.once('secure', () => {
      secured = true;
      clearTimeout(handshakeTimer);
      toHttp(tls);
    });
    // A hang-up mid-handshake (a phone with another pin, a scanner) ends only that connection. The stream allows
    // half-open connections, which HTTP wants once secured, so before that an 'end' has to close it here.
    tls.on('end', () => {
      if (!secured) tls.destroy();
    });
    tls.on('error', () => tls.destroy());
    tls.once('close', () => raw.destroy());
  };

  const sniff = (socket: Socket): void => {
    const timer = setTimeout(() => socket.destroy(), FIRST_BYTE_TIMEOUT_MS);
    const onClose = (): void => clearTimeout(timer);
    // A reset before the first byte has no other listener yet; without this it would be an uncaught 'error'.
    const onError = (): void => {
      socket.destroy();
    };
    socket.once('close', onClose);
    socket.on('error', onError);
    socket.once('data', (chunk: Buffer) => {
      clearTimeout(timer);
      socket.off('close', onClose);
      socket.off('error', onError); // from here the HTTP parser or the TLS socket handles errors
      socket.pause();
      socket.unshift(chunk);
      if (chunk[0] === TLS_HANDSHAKE) startTls(socket);
      else toHttp(socket);
      process.nextTick(() => socket.resume());
    });
  };

  server.removeAllListeners('connection');
  server.on('connection', sniff);
  return () => {
    server.off('connection', sniff);
    for (const handler of handlers) server.on('connection', handler);
  };
}
