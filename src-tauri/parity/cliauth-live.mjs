// CLI sign-in live on plain Node ($NODE) and the front door ($RUST, switched), each running the same fakes
// (cliauth-live.sh): the answers (checkedAt and the home folder masked), how many status runs each made, the login
// terminal's card and the line its shell typed.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
const { NODE, RUST, AUTH_DIR, SKEW, PHASE, NODE_HOME, RUST_HOME } = process.env;
const sides = [{ name: 'node', base: NODE, homes: [NODE_HOME, realpathSync(NODE_HOME)] }, { name: 'rust', base: RUST, homes: [RUST_HOME, realpathSync(RUST_HOME)] }];
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
let skew = 0, bad = 0, checks = 0;
const later = async (ms) => { skew += ms; writeFileSync(SKEW, String(skew)); await tick(200); };
const mask = (s, t) => { let x = t; for (const h of s.homes) x = x.replaceAll(h, '<home>'); return x.replace(/"checkedAt":\d+/g, '"checkedAt":0').replace(/\bterm-\d+-[a-z0-9]+\b/g, '<term>').replace(/\b1\d{12}\b/g, '<time>'); };
const ask = async (s, path, method = 'GET', headers = {}) => { const r = await fetch(`${s.base}${path}`, { method, headers }); const text = await r.text(); return { status: r.status, cache: r.headers.get('cache-control'), body: mask(s, text), raw: text }; };
const runs = (side) => { try { return readFileSync(`${AUTH_DIR}/runs.log`, 'utf8').split('\n').filter((l) => l.endsWith(`|${side}`)); } catch { return []; } };
const same = (what, v) => { checks++; const [a, b] = v.map((x) => JSON.stringify(x)); if (process.env.SHOW) console.log(`${what}: ${a.slice(0, 400)}`); if (a !== b) { bad++; console.log(`DIFFER ${what}\n node ${a.slice(0, 900)}\n rust ${b.slice(0, 900)}`); } };
const mode = (cli, m) => writeFileSync(`${AUTH_DIR}/${cli}.mode`, m);
// Each side in turn, with the status runs it made (sorted: the CLIs are read at the same time).
const each = async (what, f) => { const out = []; for (const s of sides) { const before = runs(s.name).length; const r = await f(s); out.push([r, runs(s.name).slice(before).map((l) => l.split('|')[0]).sort()]); } same(what, out); return out; };
const plain = ({ raw, ...r }) => r;
const get = (q = '') => (s) => ask(s, `/api/cli-auth${q}`).then(plain);
try {
  if (PHASE === 'claude') {
    mode('claude', 'in'); mode('codex', 'in');
    await each('claude only: one CLI read', get());
    await each('codex not enabled: 409', (s) => ask(s, '/api/cli-auth/codex/login', 'POST').then(plain));
    await each('unknown CLI: 400', (s) => ask(s, '/api/cli-auth/gemini/login', 'POST').then(plain));
  } else if (PHASE === 'broken') {
    await each('enabledClis null: 500', get());
    // Node's Express answers its own 500 page for the login: only the status is compared (README).
    await each('enabledClis null: login fails', (s) => ask(s, '/api/cli-auth/claude/login', 'POST').then((r) => r.status));
  } else {
    mode('claude', 'in'); mode('codex', 'out');
    await each('first read runs both', get());
    await each('cached: no run', get());
    await each('refresh within 10 s: still cached', get('?refresh=1'));
    await later(11_000); mode('claude', 'out'); mode('codex', 'apikey');
    await each('refresh=2 is not a refresh', get('?refresh=2'));
    await each('refresh twice is not a refresh', get('?refresh=1&refresh=1'));
    await each('refresh after 10 s runs again', get('?refresh=1'));
    await later(5 * 60_000 + 1000); mode('claude', 'unknown'); mode('codex', 'missing');
    await each('after 5 min, five at once share one run each', (s) => Promise.all(Array.from({ length: 5 }, () => get()(s))));
    await later(5 * 60_000 + 1000); mode('claude', 'apikey'); mode('codex', 'slow');
    await each('a run that never ends: timed out', get());
    for (const cli of ['claude', 'codex']) {
      await each(`${cli} login opens a terminal`, async (s) => {
        const r = await ask(s, `/api/cli-auth/${cli}/login`, 'POST', { 'x-aasc-client-id': 'cliauth-live' });
        const id = JSON.parse(r.raw).data?.terminalId;
        // The fake login logs its line and stays 4 s: the card and the terminal list while it runs.
        const isLogin = (l) => /login/.test(l) && !/status/.test(l);
        let typed = [];
        for (let i = 0; i < 80 && typed.length === 0; i++) { await tick(100); typed = runs(s.name).filter(isLogin); }
        const listed = JSON.parse((await ask(s, '/api/terminals')).raw).terminals ?? [];
        const terminals = listed.filter((t) => t.terminalId === id).map((t) => mask(s, JSON.stringify({ ...t, createdAt: 0 })));
        const all = JSON.parse((await ask(s, '/api/sessions')).raw);
        const card = Object.values(all.sessions ?? all).find((c) => c.terminalId === id);
        const pick = card && { status: card.status, source: card.source, sshHost: card.sshHost, sshCommand: card.sshCommand, cliSource: card.cliSource, sshConfig: card.sshConfig, title: card.title ?? null, projectName: card.projectName, projectPath: card.projectPath };
        // The login lines are compared here, not as status runs.
        writeFileSync(`${AUTH_DIR}/runs.log`, readFileSync(`${AUTH_DIR}/runs.log`, 'utf8').split('\n').filter((l) => !(l.endsWith(`|${s.name}`) && isLogin(l))).join('\n') + '\n');
        return [r.status, r.body, typed.map((l) => l.split('|')[0]), terminals, mask(s, JSON.stringify(pick ?? null))];
      });
      await tick(4500);
    }
  }
} catch (e) { bad++; console.log(`NOT REACHED: ${e.message}`); }
console.log(`${PHASE}: ${bad ? `${bad} of ${checks} DIFFER` : `${checks} match`}`);
process.exit(bad ? 1 : 0);
