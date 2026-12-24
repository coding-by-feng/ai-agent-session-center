// Home-network HTTPS live on plain Node ($NODE) and the front door with LITEPLUS_AUTH=1 ($RUST), both with the key and
// certificate in $CERT's folder. Compared: the certificate each serves (its pin is the file's), ALPN and protocol,
// old TLS refused, the same answers over https and http (the gates included), a socket over TLS, a connection that
// opens a handshake with junk, and one that sends nothing (closed after 30 s).
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import WebSocket from 'ws';

const { NODE, RUST, CERT } = process.env;
const PIN = createHash('sha256').update(new X509Certificate(readFileSync(CERT, 'utf8')).raw).digest('hex');
const sides = [NODE, RUST];
let bad = 0, checks = 0;
const same = (what, v) => {
  checks++;
  const [a, b] = v.map((x) => JSON.stringify(x));
  if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 300)}`);
  if (a !== b) { bad++; console.log(`DIFFER ${what}\n node ${a.slice(0, 500)}\n rust ${b.slice(0, 500)}`); }
};
const both = async (what, f) => same(what, await Promise.all(sides.map(f)));

// A TLS connection's facts: the pin of the certificate served, ALPN, protocol; or why it failed.
const hello = (addr, opts = {}) => new Promise((resolve) => {
  const [host, port] = addr.split(':');
  const s = tls.connect({ host, port: Number(port), rejectUnauthorized: false, ALPNProtocols: ['http/1.1'], servername: undefined, ...opts }, () => {
    const der = s.getPeerX509Certificate()?.raw;
    resolve({ pin: der ? createHash('sha256').update(der).digest('hex') === PIN : null, alpn: s.alpnProtocol, protocol: s.getProtocol() });
    s.end();
  });
  s.on('error', (e) => resolve({ error: e.code ?? 'error' }));
});

// One request over plain http or pinned https: status and body (times masked).
const ask = (addr, path, { secure = false, headers = {}, method = 'GET' } = {}) => new Promise((resolve) => {
  const [host, port] = addr.split(':');
  const mod = secure ? https : http;
  const req = mod.request({ host, port: Number(port), path, method, headers, rejectUnauthorized: false,
    checkServerIdentity: (_h, cert) => (createHash('sha256').update(cert.raw).digest('hex') === PIN ? undefined : new Error('wrong pin')) }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').replace(/"uptime":[0-9.e+-]+/, '"uptime":0');
      resolve({ status: res.statusCode, body: text.slice(0, 400) });
    });
  });
  req.on('error', (e) => resolve({ error: e.message }));
  req.end();
});

// How a raw connection ends: who closed it, and after how long (whole seconds).
const raw = (addr, bytes, wait) => new Promise((resolve) => {
  const [host, port] = addr.split(':');
  const started = Date.now();
  const s = net.connect(Number(port), host, () => { if (bytes) s.write(bytes); });
  let got = 0;
  s.on('data', (d) => { got += d.length; });
  const timer = setTimeout(() => { s.destroy(); resolve({ open: true }); }, wait);
  s.on('close', () => { clearTimeout(timer); resolve({ closed: true, after: Math.round((Date.now() - started) / 1000), answered: got > 0 }); });
  s.on('error', () => {});
});

const socket = (addr, secure) => new Promise((resolve) => {
  const ws = new WebSocket(`${secure ? 'wss' : 'ws'}://${addr}/`, { rejectUnauthorized: false });
  const done = (v) => { clearTimeout(timer); ws.removeAllListeners(); ws.on('error', () => {}); try { ws.terminate(); } catch {} resolve(v); };
  const timer = setTimeout(() => done('open'), 1000);
  ws.on('message', () => done('open'));
  ws.on('close', (code, reason) => done({ code, reason: reason.toString() }));
  ws.on('error', (e) => done({ error: e.message }));
});

try {
  await both('handshake', (a) => hello(a));
  await both('handshake, TLS 1.2 only', (a) => hello(a, { maxVersion: 'TLSv1.2' }));
  await both('handshake, TLS 1.1 at most', (a) => hello(a, { maxVersion: 'TLSv1.1', minVersion: 'TLSv1' }));
  await both('handshake, no ALPN', (a) => hello(a, { ALPNProtocols: undefined }));
  await both('handshake, ALPN h2 only', (a) => hello(a, { ALPNProtocols: ['h2'] }));
  for (const secure of [false, true]) {
    const t = secure ? 'https' : 'http';
    await both(`${t} health`, (a) => ask(a, '/api/health-check', { secure }));
    await both(`${t} auth status`, (a) => ask(a, '/api/auth/status', { secure }));
    await both(`${t} sessions`, (a) => ask(a, '/api/sessions', { secure }));
    await both(`${t} sessions, forwarded`, (a) => ask(a, '/api/sessions', { secure, headers: { 'x-forwarded-for': '1.2.3.4' } }));
    await both(`${t} sessions, other host`, (a) => ask(a, '/api/sessions', { secure, headers: { host: 'evil.test' } }));
    await both(`${t} socket`, (a) => socket(a, secure));
  }
  // The same answer over both transports, on each side.
  for (const [i, a] of sides.entries()) {
    const [p, s] = await Promise.all([ask(a, '/api/sessions'), ask(a, '/api/sessions', { secure: true })]);
    checks++;
    if (JSON.stringify(p) !== JSON.stringify(s)) { bad++; console.log(`DIFFER ${i ? 'rust' : 'node'} http vs https\n ${JSON.stringify(p)}\n ${JSON.stringify(s)}`); }
  }
  await both('an empty ClientHello', (a) => raw(a, Buffer.from([0x16, 0x03, 0x01, 0x00, 0x04, 0x01, 0x00, 0x00, 0x00]), 5000));
  await both('a ClientHello of junk', (a) => raw(a, Buffer.from([0x16, 0x03, 0x01, 0x00, 0x08, 0x01, 0x00, 0x00, 0x04, 9, 9, 9, 9]), 5000));
  // Known: a record of no known type ends the connection on both, OpenSSL with an alert, rustls without (it fails
  // while reading the record, before there is a message to answer). Shown, not counted.
  const odd = await Promise.all(sides.map((a) => raw(a, Buffer.from([0x16, 0x03, 0x01, 0x00, 0x05, 1, 2, 3, 4, 5, 6, 7, 8]), 5000)));
  console.log(`known: a record of no known type: node ${JSON.stringify(odd[0])}, rust ${JSON.stringify(odd[1])}`);
  if (!odd.every((o) => o.closed)) { bad++; console.log('DIFFER a record of no known type left the connection open'); }
  await both('plain junk', (a) => raw(a, Buffer.from('NOT HTTP\r\n\r\n'), 5000));
  await both('nothing sent', (a) => raw(a, null, 35_000));
} catch (e) {
  bad++;
  console.log(`FAILED ${e.stack}`);
}
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match`);
process.exit(bad ? 1 : 0);
