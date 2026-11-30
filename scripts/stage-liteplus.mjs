#!/usr/bin/env node
// stage-liteplus.mjs — lays out the Node server for the Lite Plus shell (docs/plans/lite-plus.md, P1).
//
// The server bundle finds its UI and hook scripts relative to itself (server/index.ts serves
// <bundle dir>/client; the hook installer copies <bundle dir>/../hooks). So the stage mirrors that:
//   dist/liteplus-stage/dist/server-bundle.cjs
//   dist/liteplus-stage/dist/client/   ← dist/client-liteplus (npm run build:liteplus)
//   dist/liteplus-stage/hooks/         ← hooks/
// Packages come from the repo's node_modules through NODE_PATH until the app bundles its own.
//   node scripts/stage-liteplus.mjs [stage-folder]
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const stage = resolve(process.argv[2] ?? join(root, 'dist', 'liteplus-stage'));
const inputs = {
  bundle: join(root, 'dist', 'server-bundle.cjs'),
  client: join(root, 'dist', 'client-liteplus'),
  hooks: join(root, 'hooks'),
};
const missing = {
  bundle: 'npm run build:server',
  client: 'npm run build:liteplus',
  hooks: 'a checkout with hooks/',
};
for (const [name, path] of Object.entries(inputs)) {
  if (!existsSync(path)) {
    console.error(`No ${path}. Run: ${missing[name]}`);
    process.exit(1);
  }
}

rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'dist'), { recursive: true });
cpSync(inputs.bundle, join(stage, 'dist', 'server-bundle.cjs'));
cpSync(inputs.client, join(stage, 'dist', 'client'), { recursive: true });
cpSync(inputs.hooks, join(stage, 'hooks'), { recursive: true, filter: (src) => !src.includes('node_modules') });
console.log(`Lite Plus server staged in ${stage}`);
