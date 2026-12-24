/**
 * HTTPS to another computer's AASC by its certificate pin (encrypted-only network access, Dec 24 2026).
 *
 * A computer's AASC answers TLS on its usual port with a self-signed certificate (server/lanTls.ts). No CA vouches for
 * it, so this computer trusts it by its pin: the SHA-256 of the certificate's DER bytes, 64 lowercase hex, learnt from
 * the pairing link's `fp=`, a `/paths` answer proved with this computer's key, the account directory, or a sealed
 * enroll answer. Never from an unauthenticated network answer.
 *
 * The order is what makes it safe: `connectPinned` opens the TLS connection itself and checks the presented
 * certificate's fingerprint BEFORE anything else exists. Only a socket that passed is handed to `https.request` or to
 * `ws` (their `createConnection`, in its asynchronous form), so no request line, header, password, pairing code or
 * token is ever written to a connection whose certificate isn't the pinned one. A wrong certificate destroys the
 * socket and the request fails; there is no fallback to plain HTTP or to a CA check. No hostname check either: the pin
 * names the certificate, whatever address it was dialled at.
 *
 * Node built-ins only (crypto, tls, https, stream): the Client editions ship no node_modules, and the `aasc` CLI uses
 * the same module.
 */
import { createHash, X509Certificate } from 'crypto'
import { request as httpsRequest } from 'https'
import { isIP } from 'net'
import { Readable } from 'stream'
import { connect as tlsConnect, type TLSSocket } from 'tls'

/** A pin: SHA-256 of a certificate's DER bytes, 64 lowercase hex (= server/lanTls.ts FINGERPRINT_RE). */
export const TLS_PIN = /^[0-9a-f]{64}$/

export function isTlsPin(value: unknown): value is string {
  return typeof value === 'string' && TLS_PIN.test(value)
}

/** SHA-256 of DER bytes, lowercase hex: what a pin is. */
export function fingerprintOfDer(der: Uint8Array): string {
  return createHash('sha256').update(der).digest('hex')
}

/** The pin of a PEM certificate (Electron hands the window's certificate over as PEM); null when it doesn't parse. */
export function fingerprintOfPem(pem: string): string | null {
  try {
    return fingerprintOfDer(new X509Certificate(pem).raw)
  } catch {
    return null
  }
}

/** The certificate presented wasn't the pinned one. Nothing was sent. */
export class PinMismatch extends Error {
  constructor() {
    super('That address presented a certificate other than the one paired with.')
    this.name = 'PinMismatch'
  }
}

/** The handshake's own budget, past which the attempt fails (the caller's signal may end it sooner). */
export const PINNED_HANDSHAKE_TIMEOUT_MS = 10_000

export interface ConnectPinnedOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

/**
 * A TLS socket to host:port whose certificate's fingerprint is `pin`, resolved only once that is checked. Rejects with
 * PinMismatch for any other certificate (the socket is destroyed before a byte of application data goes out), and
 * with the socket's error, an abort or a timeout otherwise. A malformed pin rejects without dialling.
 */
export function connectPinned(host: string, port: number, pin: string, opts: ConnectPinnedOptions = {}): Promise<TLSSocket> {
  return new Promise<TLSSocket>((resolve, reject) => {
    if (!isTlsPin(pin)) {
      reject(new PinMismatch())
      return
    }
    if (opts.signal?.aborted) {
      reject(new Error('aborted'))
      return
    }
    // No CA and no hostname check: the pin is checked by hand below, before the socket is anyone's.
    const socket = tlsConnect({
      host,
      port,
      ...(isIP(host) ? {} : { servername: host }),
      rejectUnauthorized: false,
      ALPNProtocols: ['http/1.1'],
    })
    let settled = false
    const finish = (err: Error | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      socket.off('error', onError)
      if (err) {
        socket.destroy()
        reject(err)
      } else {
        resolve(socket)
      }
    }
    const onError = (err: Error): void => finish(err)
    const onAbort = (): void => finish(new Error('aborted'))
    const timer = setTimeout(() => finish(new Error('TLS handshake timed out')), opts.timeoutMs ?? PINNED_HANDSHAKE_TIMEOUT_MS)
    socket.once('error', onError)
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate(false)
      const raw = cert && (cert as { raw?: Buffer }).raw
      if (!raw || raw.length === 0 || fingerprintOfDer(raw) !== pin) {
        finish(new PinMismatch())
        return
      }
      finish(null)
    })
  })
}

/** What `https.request` and `ws` pass to `createConnection`. */
interface ConnectionOptions {
  host?: string | null
  hostname?: string | null
  port?: number | string | null
  signal?: AbortSignal
}

type Oncreate = (err: Error | null, socket?: TLSSocket) => void

/** `[::1]` → `::1`: a URL's bracketed IPv6, as tls.connect wants it. */
function bareHost(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

/**
 * A `createConnection` for `https.request` and `ws` (its asynchronous form: Node's ClientRequest waits for `oncreate`).
 * The request gets its socket only after `connectPinned` checked the certificate, so it writes nothing before that.
 */
export function pinnedCreateConnection(pin: string, signal?: AbortSignal): (opts: ConnectionOptions, oncreate: Oncreate) => undefined {
  return (opts, oncreate) => {
    const host = bareHost(String(opts.hostname || opts.host || ''))
    const port = Number(opts.port)
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      oncreate(new Error('bad address'))
      return undefined
    }
    connectPinned(host, port, pin, { signal: signal ?? opts.signal }).then(
      (socket) => oncreate(null, socket),
      (err: Error) => oncreate(err),
    )
    return undefined
  }
}

/** The `ws` client options for a pinned `wss://` address: its socket comes from `pinnedCreateConnection`. */
export function pinnedWsOptions(pin: string): { createConnection: unknown } {
  return { createConnection: pinnedCreateConnection(pin) }
}

/** A fetch init, plus the pin for an https URL. */
export type PinnedInit = RequestInit & { pin?: string | null }

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304])

function headersOf(init: RequestInit): Record<string, string> {
  const out: Record<string, string> = {}
  new Headers(init.headers ?? {}).forEach((value, key) => { out[key] = value })
  return out
}

type PinnedBody = { kind: 'none' } | { kind: 'bytes'; bytes: Buffer } | { kind: 'stream'; stream: ReadableStream<Uint8Array> }

/** The bodies a pinned request sends: none, a string, bytes, or a stream (a project's pack, sent chunked). */
function bodyOf(body: RequestInit['body']): PinnedBody | null {
  if (body === undefined || body === null) return { kind: 'none' }
  if (typeof body === 'string') return { kind: 'bytes', bytes: Buffer.from(body) }
  if (body instanceof Uint8Array) return { kind: 'bytes', bytes: Buffer.from(body.buffer, body.byteOffset, body.byteLength) }
  if (body instanceof ArrayBuffer) return { kind: 'bytes', bytes: Buffer.from(body) }
  if (typeof (body as ReadableStream).getReader === 'function') return { kind: 'stream', stream: body as ReadableStream<Uint8Array> }
  return null
}

/** One request over a pinned socket, answered as a fetch Response. Redirects are answers, never followed. */
function pinnedRequest(url: URL, init: PinnedInit, pin: string): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const body = bodyOf(init.body)
    if (!body) {
      reject(new TypeError('A pinned request sends a string, bytes or a stream.'))
      return
    }
    const signal = init.signal ?? undefined
    const headers = headersOf(init)
    if (body.kind === 'bytes' && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['content-length'] = String(body.bytes.byteLength)
    }
    const req = httpsRequest(url, {
      method: init.method ?? 'GET',
      headers,
      // No `agent` (not even `false`, which makes a fresh Agent that ignores createConnection): the request's only
      // socket is the one connectPinned checked.
      createConnection: pinnedCreateConnection(pin, signal) as never,
      ...(signal ? { signal } : {}),
    }, (res) => {
      const status = res.statusCode ?? 0
      if (init.redirect === 'error' && status >= 300 && status < 400) {
        res.resume()
        reject(new TypeError('redirected'))
        return
      }
      const resHeaders = new Headers()
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue
        for (const v of Array.isArray(value) ? value : [value]) resHeaders.append(key, v)
      }
      if (NULL_BODY_STATUS.has(status)) {
        res.resume()
        resolve(new Response(null, { status, headers: resHeaders }))
        return
      }
      resolve(new Response(Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>, { status, headers: resHeaders }))
    })
    req.on('error', reject)
    if (body.kind === 'stream') {
      // Chunked. Node holds the writes until the pinned socket is handed over, so none goes out before the check.
      const source = Readable.fromWeb(body.stream as never)
      source.on('error', (err) => req.destroy(err))
      source.pipe(req)
    } else {
      req.end(body.kind === 'bytes' ? body.bytes : undefined)
    }
  })
}

/**
 * A fetch that dials an https URL by its pin when `init.pin` is given, and leaves everything else to `base` (the
 * global fetch: plain http to Tailscale or loopback, and CA-checked https to a hosted server). A self-signed
 * certificate with no pin given fails the CA check there, so leaving the pin out never means "accept anything".
 * Redirects are never followed on the pinned path (an answer is an answer).
 */
export function createPinnedFetch(base: (url: string, init: RequestInit) => Promise<Response> = (u, i) => fetch(u, i)) {
  return (url: string, init: PinnedInit = {}): Promise<Response> => {
    const { pin, ...rest } = init
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return Promise.reject(new TypeError('bad URL'))
    }
    if (parsed.protocol === 'https:' && pin !== undefined && pin !== null) {
      if (!isTlsPin(pin)) return Promise.reject(new PinMismatch())
      return pinnedRequest(parsed, rest, pin)
    }
    return base(url, rest)
  }
}

/** The pinned fetch over the global one. */
export const pinnedFetch = createPinnedFetch()
