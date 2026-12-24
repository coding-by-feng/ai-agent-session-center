// Saved prompts, live: a seeded run of saves (new, duplicate, refused), renames, uses, deletes and
// imports, through the front door ($RUST) and straight to Node ($NODE, which Rust learns of only from
// the snippets_update broadcast). GET /api/snippets is compared after each: at once after a write
// through the front door (held until the copy has it), once equal or after 2 s after a direct one.
// Ends by importing past the 500 cap, then a save refused for it (409).
const { RUST, NODE } = process.env;
const N = Number(process.argv[2] ?? 300);
let seed = 59;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const call = (base, method, path, body) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text() }));
const TEXTS = ['fix the bug', '  trim me  ', '中文提示 ✓', 'é'.repeat(400), '/review now', 'line\nbreak', 'fix the bug '];
const ids = () => fetch(`${NODE}/api/snippets`).then((r) => r.json()).then((l) => l.snippets.map((s) => s.id));
const actions = {
  save: async () => ['POST', '/api/snippets', pick([{ text: pick(TEXTS) + (rnd() < 0.5 ? ` ${Math.floor(rnd() * 20)}` : '') }, { text: pick(TEXTS), label: pick(['', ' Name ', '名字']) }])],
  'save refused': async () => ['POST', '/api/snippets', pick([{}, { text: '   ' }, { text: 'x', label: 'l'.repeat(121) }, { text: 5 }])],
  rename: async () => ['PATCH', `/api/snippets/${pick([...(await ids()), 9999, 'abc', 0])}`, pick([{ label: 'renamed' }, { label: '  spaced  ' }, { label: 'l'.repeat(121) }, {}])],
  use: async () => ['POST', `/api/snippets/${pick([...(await ids()), 9999, -1])}/use`, {}],
  delete: async () => ['DELETE', `/api/snippets/${pick([...(await ids()), 9999, 'x'])}`, undefined],
  import: async () => ['POST', '/api/snippets/import', pick([
    { snippets: [{ text: `imported ${Math.floor(rnd() * 30)}`, label: 'imp', useCount: 3, lastUsedAt: 1796000000000, createdAt: 1795000000000 }, { text: pick(TEXTS) }] },
    { snippets: [] }, { snippets: 'x' }, { snippets: [{ text: 'bad', useCount: -1 }] }, { snippets: [{ text: 'y', createdAt: 1.5 }] },
  ])],
};
const read = async (base) => { const r = await fetch(`${base}/api/snippets`); return `${r.status} ${await r.text()}`; };
const reached = new Map();
let bad = 0, checks = 0;
const step = async (direct, method, path, body, name) => {
  const r = await call(direct ? NODE : RUST, method, path, body);
  const key = `${direct ? 'node ' : ''}${name} ${r.status}`;
  reached.set(key, (reached.get(key) ?? 0) + 1);
  checks++;
  let [want, got] = [await read(NODE), await read(RUST)];
  for (let w = 0; direct && want !== got && w < 100; w++) { await new Promise((ok) => setTimeout(ok, 20)); [want, got] = [await read(NODE), await read(RUST)]; }
  if (want === got) return;
  if (bad++ < 2) { const at = [...want].findIndex((c, j) => c !== got[j]); console.log(`DIFFER after ${key}:\n  node …${want.slice(Math.max(0, at - 120), at + 120)}\n  rust …${got.slice(Math.max(0, at - 120), at + 120)}`); }
};
await step(false, 'GET', '/api/snippets', undefined, 'first read');
for (let i = 1; i <= N; i++) { const name = pick(Object.keys(actions)); const [m, p, b] = await actions[name](); await step(rnd() < 0.35, m, p, b, name); }
await step(false, 'POST', '/api/snippets/import', { snippets: Array.from({ length: 500 }, (_, k) => ({ text: `bulk ${k}` })) }, 'import to the cap');
await step(false, 'POST', '/api/snippets', { text: 'one too many' }, 'save past the cap');
const final = JSON.parse(await (await fetch(`${NODE}/api/snippets`)).text());
console.log(`reached: ${[...reached].sort().map(([k, v]) => `${k}×${v}`).join(', ')}; ${final.snippets.length} saved`);
console.log(`${checks - bad}/${checks} lists equal`);
process.exit(bad ? 1 : 0);
