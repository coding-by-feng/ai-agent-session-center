// GETs each path from $RUST (the front door) and $NODE (its original) after the same hooks, and
// compares status, content-type and the body text in key order. Times are masked: each server
// stamps its own Date.now (rows can't reorder by them: the hooks are fed 20+ ms apart).
const { RUST, NODE } = process.env;
const P = '/api/db/sessions';
const paths = [
  '/api/sessions/history', '/api/sessions/history?projectPath=/work/dir3', '/api/sessions/history?projectPath=',
  `/api/sessions/history?projectPath=${'x'.repeat(1025)}`, '/api/sessions/history?projectPath=a&projectPath=/work/dir3',
  '/api/db/projects', P, `${P}?sortBy=total_prompts&sortDir=asc`, `${P}?sortBy=total_tool_calls`, `${P}?sortBy=status&sortDir=asc`,
  `${P}?sortBy=project_name`, `${P}?sortBy=last_activity_at&sortDir=asc`, `${P}?sortBy=bogus`, `${P}?page=2&pageSize=3`,
  `${P}?page=0&pageSize=0`, `${P}?page=-1&pageSize=abc`, `${P}?page=2.9&pageSize=2e1`, `${P}?pageSize=999`, `${P}?page=5000`,
  `${P}?query=Text`, `${P}?query=%25`, `${P}?query=_`, `${P}?status=waiting`, `${P}?status=ended`, `${P}?project=/work/dir3`,
  `${P}?archived=all`, `${P}?archived=true`, `${P}?archived=1`, `${P}?dateFrom=1`, `${P}?dateFrom=abc`, `${P}?dateTo=1`,
  `${P}?dateFrom=9e15`, `${P}?status=waiting&status=ended`, `${P}?query=te+xt`, `${P}?query=%E4%B8%AD`, `${P}?sortDir=ASC`,
];
const mask = (t) => t.replace(/\b1[78]\d{11}(\.\d+)?\b/g, '<t>');
let bad = 0;
for (const p of paths) {
  const [a, b] = await Promise.all([RUST, NODE].map(async (base) => {
    const r = await fetch(base + p);
    return { status: r.status, type: r.headers.get('content-type'), body: mask(await r.text()) };
  }));
  const same = JSON.stringify(a) === JSON.stringify(b);
  if (!same) {
    bad++;
    console.log(`DIFFER ${p.slice(0, 90)}\n  rust ${a.status} ${a.type} ${a.body.slice(0, 200)}\n  node ${b.status} ${b.type} ${b.body.slice(0, 200)}`);
  }
}
const sample = await fetch(`${RUST}/api/db/sessions`).then((r) => r.json());
console.log(`${paths.length - bad}/${paths.length} paths same; /api/db/sessions total ${sample.total}`);
process.exit(bad || !sample.total ? 1 : 0);
