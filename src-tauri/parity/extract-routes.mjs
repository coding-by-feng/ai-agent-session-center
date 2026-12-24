// Lists every Express route and WS message type in server/, for the Lite Plus parity record (P0).
// Run from the repo root: node src-tauri/parity/extract-routes.mjs  → writes routes.json, ws-types.json
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
const files = [];
const walk = (dir) => readdirSync(dir).forEach((f) => { const p = join(dir, f); statSync(p).isDirectory() ? walk(p) : /\.(ts|js)$/.test(f) && !/\.test\./.test(f) && files.push(p); });
walk('server');
const routes = [], seen = new Set();
const re = /\b(\w+)\.(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`]+)\3/g;
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(re)) {
    if (/\$\{/.test(m[4]) || /server\/mcp\/(tools|workerDeps|ledgerApi|projectIndex)/.test(file) || ['api', 'client', 'http', 'fetcher', 'remote', 'cloud', 'backend'].includes(m[1])) continue;
    if (!m[4].startsWith('/') || ['res', 'req', 'map', 'headers', 'params', 'searchParams', 'states', 'cache', 'store', 'sessions'].includes(m[1])) continue;
    const line = text.slice(0, m.index).split('\n').length, key = `${m[2]} ${m[4]} ${file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({ method: m[2].toUpperCase(), path: m[4], router: m[1], file: relative('.', file), line });
  }
}
routes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
const constants = readFileSync('server/constants.ts', 'utf8');
const block = constants.slice(constants.search(/WS_TYPES\s*=|WS_MESSAGE_TYPES\s*=/));
const ws = [...block.slice(0, block.indexOf('}')).matchAll(/(\w+)\s*:\s*'([^']+)'/g)].map(([, name, type]) => ({ name, type }));
writeFileSync('src-tauri/parity/routes.json', JSON.stringify(routes, null, 1) + '\n');
writeFileSync('src-tauri/parity/ws-types.json', JSON.stringify(ws, null, 1) + '\n');
const by = routes.reduce((m, r) => ((m[r.method] = (m[r.method] ?? 0) + 1), m), {});
console.log(`${routes.length} routes ${JSON.stringify(by)} in ${new Set(routes.map((r) => r.file)).size} files; ${ws.length} WS types`);
