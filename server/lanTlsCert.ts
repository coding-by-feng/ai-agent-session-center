// lanTlsCert.ts — a self-signed TLS certificate made with node:crypto alone (Nov 28 2026).
//
// The phone trusts this Mac's home-network HTTPS by pinning the certificate's SHA-256 (lanTls.ts), never by a
// CA, so all the certificate has to be is well formed: an ECDSA P-256 key, a v3 certificate signed with it, and
// the extensions Apple's TLS stack wants on any server certificate (serverAuth, digitalSignature, not a CA).
// Node can sign but not build X.509, and AASC must run on Windows, which has no `openssl`; hence this small DER
// writer instead of a dependency.

import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'crypto';

// ── DER ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

const seq = (...parts: Buffer[]): Buffer => tlv(0x30, Buffer.concat(parts));
const set = (...parts: Buffer[]): Buffer => tlv(0x31, Buffer.concat(parts));
const octets = (body: Buffer): Buffer => tlv(0x04, body);
const bits = (body: Buffer): Buffer => tlv(0x03, Buffer.concat([Buffer.from([0]), body]));
const utf8 = (s: string): Buffer => tlv(0x0c, Buffer.from(s, 'utf8'));
const explicit = (n: number, body: Buffer): Buffer => tlv(0xa0 | n, body);
const BOOLEAN_TRUE = Buffer.from([0x01, 0x01, 0xff]);

function integer(bytes: Buffer): Buffer {
  let b = bytes;
  while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

/** UTCTime until 2049, GeneralizedTime after (RFC 5280 §4.1.2.5). */
function time(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'; // YYYYMMDDHHMMSSZ
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2), 'ascii')) : tlv(0x18, Buffer.from(iso, 'ascii'));
}

function ipv4Bytes(ip: string): Buffer | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^(0|[1-9]\d{0,2})$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? Buffer.from(nums) : null;
}

// ── The certificate ─────────────────────────────────────────────────────────────────────────────────────────────

const ECDSA_WITH_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return critical ? seq(oid(id), BOOLEAN_TRUE, octets(value)) : seq(oid(id), octets(value));
}

export interface SelfSignedOptions {
  /** Shown as the certificate's name; cut to 64 characters. */
  commonName: string;
  /** IPv4 addresses for the subjectAltName. Advisory only: the phone checks the pin, not the address. */
  ipAddresses?: string[];
  now?: Date;
  /** How long it stays valid. A new certificate means a new pin, so this is long. */
  validDays?: number;
}

export interface SelfSigned {
  keyPem: string;
  certPem: string;
  /** The certificate's DER bytes, which the pin hashes. */
  der: Buffer;
}

export function createSelfSignedCertificate(opts: SelfSignedOptions): SelfSigned {
  const now = opts.now ?? new Date();
  const days = opts.validDays ?? 3650;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const name = seq(set(seq(oid('2.5.4.3'), utf8(opts.commonName.slice(0, 64) || 'AASC'))));
  const serial = randomBytes(16);
  serial[0] &= 0x7f; // positive
  const sanEntries = [
    tlv(0x82, Buffer.from('localhost', 'ascii')), // dNSName
    ...(opts.ipAddresses ?? []).map(ipv4Bytes).filter((b): b is Buffer => b !== null).map((b) => tlv(0x87, b)), // iPAddress
  ];
  const extensions = seq(
    extension('2.5.29.19', true, seq()), // basicConstraints: not a CA
    extension('2.5.29.15', true, bits(Buffer.from([0x80]))), // keyUsage: digitalSignature
    extension('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))), // extKeyUsage: serverAuth
    extension('2.5.29.17', false, seq(...sanEntries)), // subjectAltName
  );
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))), // v3
    integer(serial),
    ECDSA_WITH_SHA256,
    name,
    seq(time(new Date(now.getTime() - 86_400_000)), time(new Date(now.getTime() + days * 86_400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    explicit(3, extensions),
  );
  const signature = sign('sha256', tbs, privateKey as KeyObject); // DER-encoded ECDSA signature
  const der = seq(tbs, ECDSA_WITH_SHA256, bits(signature));
  const certPem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`;
  return { keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, certPem, der };
}
