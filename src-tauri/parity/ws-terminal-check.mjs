// Who may reach a Rust-owned terminal over the WebSocket, on a switched front door ($BASE, launching the
// fake agent in $WORK_DIR): a local socket that subscribed, and nobody else. Exits 1 on any failure.
import WebSocket from 'ws';
const { BASE, WORK_DIR } = process.env;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const open = async (headers = {}) => {
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/?clientId=check&label=check`, { headers });
  const s = { ws, text: '', closed: null, send: (m) => ws.send(JSON.stringify(m)) };
  ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'terminal_output') s.text += Buffer.from(m.data, 'base64').toString(); });
  ws.on('close', (c) => { s.closed = c; }); ws.on('error', () => {});
  await new Promise((ok) => { ws.once('open', ok); ws.once('error', ok); });
  return s;
};
const r = await fetch(`${BASE}/api/terminals`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workingDir: WORK_DIR, command: 'claude', forceNew: true, sessionTitle: 'Ws' }) }).then((x) => x.json());
const id = r.terminalId;
const own = await open();
own.send({ type: 'terminal_subscribe', terminalId: id });
for (let i = 0; i < 100 && !own.text.includes('Claude Code'); i++) await sleep(100);
let failed = 0;
const check = (what, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };
check('the fake agent runs', own.text.includes('PARITY-STUB-CLAUDE'));
if (failed) process.exit(1);
const type = (s, data) => s.ws.readyState === 1 && s.send({ type: 'terminal_input', terminalId: id, data: `${data}\r` });
const ran = async (word) => { await sleep(900); return own.text.includes(`answering: ${word}`); };
type(own, 'mine'); check('a subscribed socket types', await ran('mine'));
const other = await open();
type(other, 'unsubscribed'); check('a socket that did not subscribe cannot type', !(await ran('unsubscribed')));
check('nor does it hear output', other.text === '');
for (const [what, headers] of [['a foreign page', { origin: 'https://evil.example' }], ['a foreign host', { host: 'evil.example' }], ['a forwarded request', { 'x-forwarded-for': '203.0.113.9' }]]) {
  const s = await open(headers);
  const word = what.replace(/ /g, '');
  if (s.ws.readyState === 1) s.send({ type: 'terminal_subscribe', terminalId: id });
  type(s, word);
  check(`${what} cannot type (socket ${s.closed ?? 'open'})`, !(await ran(word)));
  check(`${what} hears nothing`, s.text === '');
}
own.send({ type: 'terminal_subscribe', terminalId: id }); await sleep(300); own.text = '';
type(own, 'twice'); await sleep(900);
check('subscribing twice hears output once', own.text.split('answering: twice').length === 2);
own.send({ type: 'terminal_disconnect', terminalId: id }); await sleep(200); own.text = '';
type(own, 'gone'); await sleep(900);
check('a disconnected socket hears nothing', own.text === '');
own.send({ type: 'terminal_subscribe', terminalId: id }); await sleep(400);
check('and its typing was dropped', !own.text.includes('answering: gone'));
await fetch(`${BASE}/api/terminals/${id}`, { method: 'DELETE' });
process.exit(failed ? 1 : 0);
