/**
 * A fetch for another computer's same-port HTTPS (lanTls.ts), trusted by its pin alone (encrypted-only access,
 * Dec 24 2026). The certificate is self-signed, so no CA and no host name apply: the connection is opened first, the
 * SHA-256 of the certificate the server presented is compared with the pin, and only then is the request written.
 * A certificate that doesn't match ends the connection before a single request byte (a Bearer never leaves).
 *
 * Only what peerClient.ts uses: method, string headers, a string body, `redirect: 'error'` (a 3xx is refused, never
 * followed) and a signal. The answer is a standard Response.
 */
import { createHash } from 'crypto';
import { request as httpsRequest, type RequestOptions } from 'https';
import { Readable } from 'stream';
import { connect as tlsConnect, type TLSSocket } from 'tls';
import { FINGERPRINT_RE } from '../lanTls.js';
import type { FetchLike } from './peerClient.js';

function headersOf(init: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

export function pinnedFetch(pin: string): FetchLike {
  return (url, init) =>
    new Promise<Response>((resolve, reject) => {
      const target = new URL(url);
      if (!FINGERPRINT_RE.test(pin)) return reject(new Error('Not a certificate pin'));
      if (target.protocol !== 'https:') return reject(new Error('A pinned request needs an https URL'));
      const signal = init.signal ?? undefined;
      if (signal?.aborted) return reject(abortReason(signal));

      const host = target.hostname.replace(/^\[|\]$/g, '');
      const port = Number(target.port || 443);
      let settled = false;
      /** The connection while it is ours (before the pin matched): an abort must end it, the request can't yet. */
      let opening: TLSSocket | null = null;
      const fail = (err: Error): void => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const req = httpsRequest({
        host,
        port,
        method: init.method ?? 'GET',
        path: `${target.pathname}${target.search}`,
        headers: headersOf(init),
        // No agent: with `createConnection` and no agent, Node uses the connection given (an agent, `false` included,
        // would open its own and verify against the system CAs). It is handed over only once the pin matched.
        createConnection: (_opts: unknown, ready: (err: Error | null, socket?: TLSSocket) => void) => {
          const socket = tlsConnect({ host, port, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] });
          opening = socket;
          socket.once('secureConnect', () => {
            opening = null;
            const cert = socket.getPeerCertificate();
            const presented = cert?.raw ? createHash('sha256').update(cert.raw).digest('hex') : '';
            if (presented !== pin) {
              socket.destroy();
              ready(new Error('The computer presented a certificate that is not its pinned one'));
              return;
            }
            ready(null, socket);
          });
          socket.once('error', (err) => {
            opening = null;
            ready(err);
          });
          return undefined;
        },
      } as RequestOptions);

      const onAbort = (): void => {
        const err = abortReason(signal!);
        opening?.destroy();
        req.destroy(err);
        fail(err);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const done = (): void => signal?.removeEventListener('abort', onAbort);

      req.on('error', (err) => {
        done();
        fail(err);
      });
      req.on('response', (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && init.redirect !== 'manual') {
          res.resume();
          req.destroy();
          done();
          fail(new TypeError('The computer answered with a redirect, which is never followed'));
          return;
        }
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) for (const v of value) headers.append(key, v);
          else if (value !== undefined) headers.set(key, value);
        }
        res.once('close', done);
        settled = true;
        const body = status === 204 || status === 304 ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
        resolve(new Response(body, { status, statusText: res.statusMessage, headers }));
      });
      if (typeof init.body === 'string') req.write(init.body);
      req.end();
    });
}
