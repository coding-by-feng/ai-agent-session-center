#!/usr/bin/env node
// liteplus-port-mirror.mjs — copies one server module (and what it and its tests import) into its own
// folder under src-tauri/port/, where rust-anything sees it as one unit (docs/plans/lite-plus.md, P2).
//
// rust-anything's unit is a folder, and server/ is one 156-file unit. A mirror keeps the shipped server
// untouched (Full, Lite and the CLI server don't change). Re-run it before `rust-anything record` or
// `map`: the mirror must match the original, or the recording describes old code.
//
// Type-only files (src/types/) are copied without their /** */ doc comments: rust-anything 5.0.2 reads
// a capitalised word there ("Length of the window…") as a type name and refuses every export whose
// types carry such a comment. They emit no JavaScript, so the recorded code is still the original.
//   node scripts/liteplus-port-mirror.mjs plan-usage [--check]
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const MIRRORS = {
  'plan-usage': [
    'server/planUsageCodec.ts',
    'src/types/session.ts',
    'src/types/central.ts',
    'src/lib/attention.ts',
    'src/lib/cliDetect.ts',
    'src/lib/agentKinds.ts',
    'test/planUsageCodec.test.ts',
  ],
  title: ['server/sessionTitle.ts', 'test/sessionTitle.test.ts'],
  queue: ['server/sessionQueueCodec.ts', 'test/sessionQueueCodec.test.ts'],
  interrupt: ['server/interruptionDetector.ts', 'src/lib/ansi.ts', 'test/interruptionDetector.test.ts'],
};

const [name, flag] = process.argv.slice(2);
const files = MIRRORS[name];
if (!files) {
  console.error(`Unknown mirror "${name}". Known: ${Object.keys(MIRRORS).join(', ')}`);
  process.exit(1);
}
const mirror = join(root, 'src-tauri', 'port', name);

// Files whose interfaces carry doc comments rust-anything misreads (`The` taken for a type), stripped too.
const STRIPPED = new Set(['server/interruptionDetector.ts', 'server/sessionQueueCodec.ts', 'server/sessionTitle.ts']);
const isTypeOnly = (file) => file.startsWith('src/types/') || STRIPPED.has(file);
const stripDocComments = (text) => text.replace(/\/\*\*[\s\S]*?\*\//g, '');
/** What the mirror holds for a file: the original, or for a type-only file the original minus doc comments. */
const mirrored = (file) => {
  const text = readFileSync(join(root, file), 'utf8');
  return isTypeOnly(file) ? stripDocComments(text) : text;
};

if (flag === '--check') {
  const stale = files.filter((f) => !existsSync(join(mirror, f))
    || readFileSync(join(mirror, f), 'utf8') !== mirrored(f));
  for (const f of stale) console.error(`${name}: ${f} differs from the original. Run: node scripts/liteplus-port-mirror.mjs ${name}`);
  process.exit(stale.length ? 1 : 0);
}

for (const f of files) {
  const to = join(mirror, f);
  rmSync(to, { force: true });
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, mirrored(f));
}
writeFileSync(join(mirror, 'package.json'), `${JSON.stringify({ name: `liteplus-port-${name}`, private: true, type: 'module' }, null, 2)}\n`);
writeFileSync(join(mirror, 'vitest.config.ts'), [
  "import { defineConfig } from 'vitest/config';",
  "import { resolve } from 'node:path';",
  '',
  '// The mirror runs the original test file against the copied original (scripts/liteplus-port-mirror.mjs).',
  "export default defineConfig({ resolve: { alias: { '@': resolve(import.meta.dirname, 'src') } }, test: { include: ['test/**/*.test.ts'] } });",
  '',
].join('\n'));
const nodeModules = join(mirror, 'node_modules');
if (!existsSync(nodeModules)) symlinkSync(join(root, 'node_modules'), nodeModules, 'dir');
console.log(`Mirrored ${files.length} files into ${mirror}`);
