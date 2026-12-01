// Writes liteplus-server's copy of each CLI's built-in commands (server/commandIndex.ts) to
// src-tauri/server/data/builtin_commands.json; with --check, fails when the copy is out of date.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { transformSync } from 'esbuild';
const repo = process.env.REPO ?? resolve(import.meta.dirname, '../..');
const source = readFileSync(join(repo, 'server/commandIndex.ts'), 'utf8');
const list = (name) => { const a = source.indexOf(`const ${name}: BuiltinSpec[] = [`), b = source.indexOf('\n];', a); if (a < 0 || b < 0) throw new Error(name); return new Function(`${transformSync(source.slice(a, b + 3), { loader: 'ts' }).code}; return ${name};`)(); };
const rows = (all) => all.map(({ name, description }) => `    ${JSON.stringify([name, description])}`).join(',\n');
const text = `{\n  "claude": [\n${rows(list('CLAUDE_BUILTINS'))}\n  ],\n  "codex": [\n${rows(list('CODEX_BUILTINS'))}\n  ]\n}\n`;
const file = join(import.meta.dirname, '../server/data/builtin_commands.json');
if (process.argv[2] !== '--check') writeFileSync(file, text);
else if (readFileSync(file, 'utf8') !== text) { console.log('builtin_commands.json is out of date: node src-tauri/parity/builtin-commands.mjs'); process.exit(1); }
