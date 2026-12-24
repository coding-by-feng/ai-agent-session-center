// Finds the full path of each GET route in routes.json on a running scratch server ($BASE), with
// `:param`s filled by a missing id, and writes inputs.jsonl for `rust-anything app record`.
// Skips routes that reach the network, spawn agent CLIs or need a cloud sign-in.
import { readFileSync, writeFileSync } from 'node:fs';
const BASE = process.env.BASE ?? 'http://127.0.0.1:3999';
const SKIP = /server\/(cloud|mcp|hosted|cliAuth|cliVersions|voice|push|projectSync)|\{\*splat\}|^\/$/;
const routes = JSON.parse(readFileSync('src-tauri/parity/routes.json', 'utf8'))
  .filter((r) => r.method === 'GET' && !SKIP.test(`${r.file}${r.path}`) && r.path !== '/');
const fill = (p) => p.replace(/:(\w+)\??/g, (_, n) => (/id$|Id$/.test(n) ? 'parity-missing' : 'x'));
const cases = [], misses = [];
for (const r of routes) {
  const path = fill(r.path);
  let hit = null;
  for (const candidate of [...new Set([`/api${path}`, path, `/api/mobile${path}`, `/api/project-transfer${path}`, `/api/resources${path}`])]) {
    const res = await fetch(BASE + candidate, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!res) continue;
    const body = await res.text();
    if (res.status === 404 && /Cannot GET|<!DOCTYPE/i.test(body)) continue;
    if (res.status === 200 && /<!DOCTYPE html/i.test(body) && !/\.html$/.test(candidate)) continue; // the SPA fallback
    hit = { candidate, status: res.status };
    break;
  }
  if (!hit) { misses.push(`${r.path} (${r.file}:${r.line})`); continue; }
  cases.push({ name: `GET ${hit.candidate}`.replace(/[^\w/.-]+/g, '_'), method: 'GET', path: hit.candidate, headers: { accept: 'application/json' } });
  process.stdout.write(`${hit.status} ${hit.candidate}\n`);
}
const unique = [...new Map(cases.map((c) => [c.path, c])).values()];
writeFileSync('src-tauri/parity/inputs.jsonl', unique.map((c) => JSON.stringify(c)).join('\n') + '\n');
process.stdout.write(`${unique.length} GET cases; not found: ${misses.length}\n${misses.join('\n')}\n`);
