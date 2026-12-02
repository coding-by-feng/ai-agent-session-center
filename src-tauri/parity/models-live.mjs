// Model lists live on plain Node ($NODE) and the front door ($RUST, switched), each asking the same fakes
// (models-live.sh): status, Cache-Control and body compared, `refreshedAt` masked; caching, a refresh shared by
// concurrent callers, the stale list after a failed refresh, and a 503 with no list.
import { readFileSync, writeFileSync } from 'node:fs';
const { NODE, RUST, MODELS_DIR, SKEW } = process.env;
let skew = 0;
const later = async (ms) => { skew += ms; writeFileSync(SKEW, String(skew)); await new Promise((r) => setTimeout(r, 200)); };
const sides = [{ name: 'node', base: NODE }, { name: 'rust', base: RUST }];
let bad = 0, checks = 0;
const ask = async (s, cli) => { const r = await fetch(`${s.base}/api/${cli}/models`); return { status: r.status, cache: r.headers.get('cache-control'), type: r.headers.get('content-type'), body: (await r.text()).replace(/"refreshedAt":"[^"]*"/, '"refreshedAt":"<t>"') }; };
const same = (what, v) => { checks++; const [a, b] = v.map((x) => JSON.stringify(x)); if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 300)}`); if (a !== b) { bad++; console.log(`DIFFER ${what}\n node ${a.slice(0, 700)}\n rust ${b.slice(0, 700)}`); } };
const mode = (cli, m) => writeFileSync(`${MODELS_DIR}/${cli}.mode`, m);
const probes = () => { try { return readFileSync(`${MODELS_DIR}/probes.log`, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
// Each side alone, so the probe counts are its own.
const each = async (what, cli, f = (s) => ask(s, cli)) => { const out = []; for (const s of sides) { const before = probes(); out.push([await f(s), probes() - before]); } same(what, out); return out; };
try {
  for (const cli of ['claude', 'codex']) {
    mode(cli, 'exit'); await each(`${cli}: probe exits, nothing cached`, cli);
    mode(cli, 'error'); await each(`${cli}: probe says error, nothing cached`, cli);
    mode(cli, 'none'); await each(`${cli}: nothing selectable`, cli);
    mode(cli, 'banner'); await each(`${cli}: banner then the list`, cli);
    mode(cli, 'list2'); await each(`${cli}: cached, no probe`, cli);
    await each(`${cli}: five at once share the cache`, cli, (s) => Promise.all(Array.from({ length: 5 }, () => ask(s, cli))));
    // Past the cache's life: a failed refresh gives the old list, stale; a timed-out one too; then a new list.
    const ttl = cli === 'claude' ? 30 * 60_000 : 5 * 60_000;
    await later(ttl + 1000);
    mode(cli, 'error'); await each(`${cli}: refresh fails, stale list`, cli);
    mode(cli, 'silent'); await each(`${cli}: refresh times out, stale list`, cli);
    mode(cli, 'list2'); await each(`${cli}: five at once share one refresh`, cli, (s) => Promise.all(Array.from({ length: 5 }, () => ask(s, cli))));
    await each(`${cli}: the new list cached`, cli);
    await later(ttl - 2000); await each(`${cli}: still cached just before it expires`, cli);
  }
} catch (e) { bad++; console.log(`NOT REACHED: ${e.message}`); }
console.log(bad ? `${bad} of ${checks} DIFFER` : `${checks} match`);
process.exit(bad ? 1 : 0);
