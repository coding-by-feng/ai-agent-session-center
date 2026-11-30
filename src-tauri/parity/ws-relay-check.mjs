// The front door's WebSocket relay: a socket through $RUST and one straight to $NODE (the same
// Node) receive the same messages while the hook corpus is fed; per-connection ids are masked.
// Then Node's connection gate must reach the client through the relay: a foreign Origin closes
// 4003, a foreign Host is refused (no password set) with the same code as straight to Node.
import { readFileSync } from 'node:fs';
import WebSocket from '../../node_modules/ws/wrapper.mjs';
const { RUST, NODE } = process.env;
const ws = (base, headers = {}) => new WebSocket(base.replace('http', 'ws') + '/', { headers });
const collect = (sock) => { const got = []; sock.on('message', (m) => got.push(String(m))); return got; };
const opened = (s) => new Promise((ok, no) => { s.once('open', ok); s.once('error', no); });
// A socket still open after 3 s counts as 'open' (a gate that let it through).
const closed = (s) => new Promise((ok) => {
  const t = setTimeout(() => { ok('open'); s.terminate(); }, 3000);
  s.once('close', (code, reason) => { clearTimeout(t); ok(`${code} ${reason}`); });
});
const [viaRust, direct] = [ws(RUST), ws(NODE)];
const [a, b] = [collect(viaRust), collect(direct)];
await Promise.all([opened(viaRust), opened(direct)]);
// Each socket's arrival is announced to the other (presence_update): compare only what follows.
await new Promise((ok) => setTimeout(ok, 500));
const [skipA, skipB] = [a.length, b.length];
const events = readFileSync('src-tauri/parity/hooks.jsonl', 'utf8').split('\n').filter(Boolean).slice(0, 60);
for (const e of events) await fetch(`${RUST}/api/hooks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: e });
await new Promise((ok) => setTimeout(ok, 1500));
// Client to Node: a replay request answered with the buffered events, on both sockets.
const before = [a.length, b.length];
for (const s of [viaRust, direct]) s.send(JSON.stringify({ type: 'replay', sinceSeq: 0 }));
await new Promise((ok) => setTimeout(ok, 1000));
const replayed = [a.length - before[0], b.length - before[1]];
console.log(`replay answered: relay ${replayed[0]}, direct ${replayed[1]}`);
viaRust.close(); direct.close();
const mask = (m) => m.replace(/"(clientId|connectionId|id|sampledAt|at|ts|serverTime)":("[^"]*"|\d+)/g, '"$1":"<x>"').replace(/\b1[78]\d{11}\b/g, '<t>');
a.splice(0, skipA); b.splice(0, skipB);
const [x, y] = [a.map(mask), b.map(mask)];
const types = (l) => l.map((m) => JSON.parse(m).type);
const same = JSON.stringify(x) === JSON.stringify(y);
console.log(`messages: relay ${a.length}, direct ${b.length}; ${same ? 'same' : 'DIFFER'}; types ${[...new Set(types(a))].join(',')}`);
if (!same) { const i = x.findIndex((m, k) => m !== y[k]); console.log(`  first difference at ${i}\n  relay  ${x[i]?.slice(0, 200)}\n  direct ${y[i]?.slice(0, 200)}`); }
const gate = [];
for (const headers of [{ origin: 'http://evil.test' }, { host: 'evil.test' }]) {
  const [r, d] = [ws(RUST, headers), ws(NODE, headers)];
  r.on('error', () => {}); d.on('error', () => {});
  const [cr, cd] = await Promise.all([closed(r), closed(d)]);
  gate.push(cr === cd);
  console.log(`${JSON.stringify(headers)}: relay "${cr}", direct "${cd}"`);
}
process.exit(same && a.length > 10 && replayed[0] > 0 && replayed[0] === replayed[1] && gate.every(Boolean) ? 0 : 1);
