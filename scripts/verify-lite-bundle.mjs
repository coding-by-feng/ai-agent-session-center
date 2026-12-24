#!/usr/bin/env node
// Fails the Lite (or Lite Plus) build when its UI still carries what it hides, or lost what it must keep.
// A hidden route that stays in the bundle costs size without showing anywhere, and a lost
// phone chunk only shows up on a paired phone, so neither would be noticed by looking at the app.
//   node scripts/verify-lite-bundle.mjs [client-folder] [edition]
//     edition: lite (default, folder dist/client-lite) or liteplus (Lite + REVIEW, dist/client-liteplus)
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const LITE_DROPPED = ['CyberdromeScene', 'AgendaView', 'PromptsView', 'QueueView', 'ReviewView'];
// ResourcesView: Lite's own window has no RESOURCES, but a paired phone's Manage resources is that page (Dec 24 2026).
const LITE_KEPT = ['ResourcesView', 'HistoryView', 'PhoneAppFrame', 'ProjectTab', 'AiPopupHistory', 'PopoutTerminalView'];
// Lite Plus (docs/plans/lite-plus.md) is Lite with the REVIEW tab: ReviewView moves from dropped to kept.
const EDITIONS = {
  lite: { label: 'Lite', dropped: LITE_DROPPED, kept: LITE_KEPT, build: 'npm run build:lite' },
  liteplus: {
    label: 'Lite Plus',
    dropped: LITE_DROPPED.filter((name) => name !== 'ReviewView'),
    kept: [...LITE_KEPT, 'ReviewView'],
    build: 'npm run build:liteplus',
  },
};

const editionName = process.argv[3] ?? 'lite';
const edition = EDITIONS[editionName];
if (!edition) {
  console.error(`Unknown edition "${editionName}". Use one of: ${Object.keys(EDITIONS).join(', ')}.`);
  process.exit(1);
}
const { label, dropped: DROPPED, kept: KEPT } = edition;

const folder = resolve(process.argv[2] ?? (editionName === 'liteplus' ? 'dist/client-liteplus' : 'dist/client-lite'));
let chunks;
try {
  chunks = readdirSync(join(folder, 'assets')).filter((name) => name.endsWith('.js'));
} catch {
  console.error(`No ${label} build in ${folder}. Run: ${edition.build}`);
  process.exit(1);
}

const chunkOf = (name) => (chunk) => chunk.startsWith(`${name}-`);
const stayed = DROPPED.flatMap((name) => chunks.filter(chunkOf(name)));
const lost = KEPT.filter((name) => !chunks.some(chunkOf(name)));

for (const chunk of stayed) console.error(`${label} still contains ${chunk}. Its import must be dropped when IS_LITE is true.`);
for (const name of lost) console.error(`${label} lost its ${name} chunk. A kept tab, popup window or paired phone needs it.`);
if (stayed.length > 0 || lost.length > 0) process.exit(1);

console.log(`${label} bundle OK: ${chunks.length} chunks, none of ${DROPPED.join(', ')}.`);
