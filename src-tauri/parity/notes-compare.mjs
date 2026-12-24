// Sends one sequence of notes requests to $RUST and to $NODE (both starting empty) and compares
// status, content-type and body. Millisecond times are labelled by first appearance ("<t0>"…);
// every write is spaced 5 ms. Note ids are SQLite autoincrement: equal on both from empty.
// Run after hook-corpus.mjs fed the front door (its sessions exist in both databases). A note for
// an unknown session fails the foreign key on both: Node answers Express's default error page
// with a stack trace, Rust a bare 500; only the status is compared there (known difference).
const { RUST, NODE } = process.env;
const J = { 'content-type': 'application/json' };
const S = '/api/db/sessions';
const steps = [
  ['GET', `${S}/session_id3/notes`],
  ['POST', `${S}/session_id3/notes`, { text: 'first' }], ['POST', `${S}/session_id3/notes`, { text: '  padded \n' }],
  ['POST', `${S}/session_id3/notes`, { text: '中文 😀', extra: 1 }], ['POST', `${S}/session_id4/notes`, { text: 'other session' }],
  ['POST', `${S}/a%20b/notes`, { text: 'unknown, spaced id' }], ['POST', `${S}/%E4%B8%AD/notes`, { text: 'unknown, cjk id' }],
  ['POST', `${S}/session_id3/notes`, { text: '   ' }], ['POST', `${S}/session_id3/notes`, {}], ['POST', `${S}/session_id3/notes`, { text: '' }],
  ['POST', `${S}/session_id3/notes`, { text: 'x'.repeat(50001) }], ['POST', `${S}/session_id3/notes`, { text: [] }], ['POST', `${S}/session_id3/notes`, { text: 5 }],
  ['POST', `${S}/session_id3/notes`, []], ['POST', `${S}/session_id3/notes`, '{"text":"no type"}', {}], ['POST', `${S}/session_id3/notes`, '{bad', J],
  ['POST', `${S}/session_id3/notes`, '', J],
  ['GET', `${S}/session_id3/notes`], ['GET', `${S}/session_id4/notes`], ['GET', `${S}/a%20b/notes`], ['GET', `${S}/%E4%B8%AD/notes`], ['GET', `${S}/none/notes`],
  ['PUT', '/api/db/notes/1', { text: ' edited ' }], ['PUT', '/api/db/notes/0x2', { text: 'hex id' }], ['PUT', '/api/db/notes/1.0', { text: 'float id' }],
  ['PUT', '/api/db/notes/1e0', { text: 'exp id' }], ['PUT', '/api/db/notes/abc', { text: 'x' }], ['PUT', '/api/db/notes/1.5', { text: 'x' }],
  ['PUT', '/api/db/notes/999', { text: 'x' }], ['PUT', '/api/db/notes/abc', {}], ['PUT', '/api/db/notes/%20', { text: 'space id' }],
  ['GET', `${S}/session_id3/notes`],
  ['DELETE', '/api/db/notes/2'], ['DELETE', '/api/db/notes/2'], ['DELETE', '/api/db/notes/abc'], ['DELETE', '/api/db/notes/0x3'],
  ['GET', `${S}/session_id3/notes`], ['PATCH', '/api/db/notes/1', { text: 'x' }],
];
async function run(base) {
  const times = new Map(), out = [];
  for (const [method, path, body, headers] of steps) {
    const init = { method, headers: body === undefined ? {} : (headers ?? J) };
    if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
    const r = await fetch(base + path, init);
    const text = (await r.text()).replace(/\b1[78]\d{11}\b/g, (t) => {
      if (!times.has(t)) times.set(t, `<t${times.size}>`);
      return times.get(t);
    });
    if (method !== 'GET') await new Promise((ok) => setTimeout(ok, 5));
    out.push({ step: `${method} ${path}`, status: r.status, type: r.headers.get('content-type'), body: text });
  }
  return out;
}
const [a, b] = [await run(RUST), await run(NODE)];
let bad = 0, known = 0;
a.forEach((x, i) => {
  const fkError = x.status === 500 && b[i].status === 500 && b[i].body.includes('FOREIGN KEY constraint failed');
  if (fkError) known++;
  else if (JSON.stringify(x) !== JSON.stringify(b[i])) {
    bad++;
    console.log(`DIFFER ${i} ${x.step}\n  rust ${x.status} ${x.type} ${x.body.slice(0, 240)}\n  node ${b[i].status} ${b[i].type} ${b[i].body.slice(0, 240)}`);
  }
});
const kept = a.at(-2).body.match(/"id":/g) ?? [];
console.log(`${steps.length - bad - known}/${steps.length} steps same, ${known} known foreign-key 500s; session_id3 keeps ${kept.length} notes`);
process.exit(bad || !kept.length ? 1 : 0);
