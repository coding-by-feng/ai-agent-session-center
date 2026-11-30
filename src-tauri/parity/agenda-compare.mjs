// Sends one sequence of /api/agenda requests to $RUST and to $NODE (both starting empty) and
// compares status, content-type and body. Each server's task ids are replaced by their creation
// order ("#0", "#1"…), ISO times by their order of first appearance ("<t0>"…), so a time kept or
// replaced shows; every write is spaced 5 ms so no two share a millisecond.
const { RUST, NODE } = process.env;
const J = { 'content-type': 'application/json' };
const big = (n) => 'x'.repeat(n);
const steps = [
  ['GET', '/api/agenda'],
  ['POST', '/api/agenda', { title: 'first' }],
  ['POST', '/api/agenda', { title: 'second', description: 'd', priority: 'high', tags: ['a', 'b'], dueDate: '2026-12-01', extra: 1 }],
  ['POST', '/api/agenda', { title: '中文 😀', priority: 'urgent', tags: [] }],
  ['POST', '/api/agenda', {}], ['POST', '/api/agenda', { title: '' }], ['POST', '/api/agenda', { title: big(501) }],
  ['POST', '/api/agenda', { title: '😀'.repeat(251) }], ['POST', '/api/agenda', { title: [] }], ['POST', '/api/agenda', { title: 5 }],
  ['POST', '/api/agenda', { title: 'a', priority: 'x' }], ['POST', '/api/agenda', { title: 'a', tags: 'x'.repeat(21) }],
  ['POST', '/api/agenda', { title: 'a', tags: [1, big(101)] }], ['POST', '/api/agenda', { title: 'a', tags: Array(21).fill('t') }],
  ['POST', '/api/agenda', { title: 'a', description: null }], ['POST', '/api/agenda', { title: 'a', dueDate: null }],
  ['POST', '/api/agenda', { title: '', priority: 'q', tags: [1], description: big(5001) }], ['POST', '/api/agenda', [1]],
  ['POST', '/api/agenda', { title: { length: 0 } }],
  ['POST', '/api/agenda', '{"title":"no type"}', {}], ['POST', '/api/agenda', '{bad json', J], ['POST', '/api/agenda', '5', J],
  ['POST', '/api/agenda', '', J], ['POST', '/api/agenda', '{"title":"t"}', { 'content-type': 'Application/JSON; charset=utf-8' }],
  ['GET', '/api/agenda'],
  ['PUT', '/api/agenda/#1', { title: 'renamed', completed: true }],
  ['PUT', '/api/agenda/#1', { dueDate: null }],
  ['PUT', '/api/agenda/#1', { completed: true }],
  ['PUT', '/api/agenda/#1', { completed: false, tags: ['z'] }],
  ['PUT', '/api/agenda/#0', {}], ['PUT', '/api/agenda/#0', '', J], ['PUT', '/api/agenda/#0', { completed: 1 }],
  ['PUT', '/api/agenda/#0', { priority: null }], ['PUT', '/api/agenda/missing', { title: 'x' }], ['PUT', '/api/agenda/missing', { title: '' }],
  ['PUT', '/api/agenda/#0', '{"title":"no type"}', {}],
  ['PATCH', '/api/agenda/#0/toggle'], ['PATCH', '/api/agenda/#2/toggle'], ['PATCH', '/api/agenda/#2/toggle'], ['PATCH', '/api/agenda/missing/toggle'],
  ['GET', '/api/agenda?completed=true'], ['GET', '/api/agenda?completed=false'], ['GET', '/api/agenda?completed=x'],
  ['GET', '/api/agenda?completed=true&completed=false'],
  ['DELETE', '/api/agenda/#2'], ['DELETE', '/api/agenda/#2'], ['DELETE', '/api/agenda/missing'],
  ['POST', '/api/agenda/#0', { title: 'x' }], ['GET', '/api/agenda/#0'],
  ['GET', '/api/agenda'],
];
async function run(base) {
  const ids = [], times = new Map(), out = [];
  for (const [method, path, body, headers] of steps) {
    const url = base + path.replace(/#(\d)/g, (_, k) => ids[k] ?? 'none');
    const init = { method, headers: body === undefined ? {} : (headers ?? J) };
    if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
    const r = await fetch(url, init);
    let text = await r.text();
    const id = method === 'POST' && r.status === 200 && path === '/api/agenda' ? JSON.parse(text).data.id : null;
    if (id) ids.push(id);
    if (method !== 'GET') await new Promise((ok) => setTimeout(ok, 5));
    ids.forEach((v, k) => { text = text.split(v).join(`#${k}`); });
    out.push({ step: `${method} ${path}`, status: r.status, type: r.headers.get('content-type'), body: text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (t) => {
      if (!times.has(t)) times.set(t, `<t${times.size}>`);
      return times.get(t);
    }) });
  }
  return out;
}
const [a, b] = [await run(RUST), await run(NODE)];
let bad = 0;
a.forEach((x, i) => {
  if (JSON.stringify(x) !== JSON.stringify(b[i])) {
    bad++;
    console.log(`DIFFER ${i} ${x.step}\n  rust ${x.status} ${x.type} ${x.body.slice(0, 260)}\n  node ${b[i].status} ${b[i].type} ${b[i].body.slice(0, 260)}`);
  }
});
const last = JSON.parse(a.at(-1).body);
console.log(`${steps.length - bad}/${steps.length} steps same; final list ${last.data?.length} tasks`);
process.exit(bad || !last.data?.length ? 1 : 0);
