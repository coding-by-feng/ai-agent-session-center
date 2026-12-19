// test/phoneSyncNow.test.ts — plan D13 (Dec 19 2026): a paired phone's Sync now for RESOURCES Cloud sync, through
// the real phone profile + phoneResourcesRouter + createPhoneResources (the cloud jobs are a stand-in).
// It must: move only what the phone may see; never send a conflict choice or a memory OK; refuse a stale
// connection name (409); and refuse a signed-in client that is neither this Mac nor a paired phone (403).
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPhoneResources, type PhoneResourcesDeps } from '../server/mobile/phoneResources.js';
import { createPhoneResourcesRouter } from '../server/mobile/phoneResourcesRouter.js';
import { createPhoneProfile, phoneRuleFor } from '../server/mobile/phoneProfile.js';
import type { CloudConnector, CloudStatus } from '../server/cloud/types.js';
import type { ResourceCatalogService } from '../server/resourceCatalog.js';
import type { ResourceCatalog, ResourceSummary } from '../src/types/resources.js';
import type { SyncItem } from '../src/types/cloudResources.js';

let home: string;
let shared: string;
let server: Server | null = null;

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'aasc-phone-sync-now-')));
  shared = join(home, 'code', 'shared-app');
  mkdirSync(shared, { recursive: true });
  mkdirSync(join(home, 'code', 'private-app'), { recursive: true });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
});

const ID = (n: number) => n.toString(16).padStart(16, '0');
const CLOUD_ID = (n: number) => `0b6e7a3c-1f2d-4e5a-9b8c-7d6e5f4a3b${String(n).padStart(2, '0')}`;

const summary = (n: number, over: Partial<ResourceSummary> = {}): ResourceSummary => ({
  id: ID(n), name: `skill-${n}`, type: 'skill', agent: 'claude', scope: 'global', origin: 'user', format: 'markdown',
  path: `~/.claude/skills/skill-${n}`, fileCount: 1, bytes: 10, mtimeMs: 0, repo: { status: 'not-tracked' },
  variantIds: [], findingCodes: [], ...over,
});

const catalog: ResourceCatalog = {
  state: 'ready', scannedAt: 1_000,
  roots: { claude: '~/.claude', codex: '~/.codex', shared: '~/.agents', repo: null },
  projects: [
    { id: 'p-shared', name: 'shared-app', path: '~/code/shared-app', exists: true, evidence: ['aasc-session'], counts: {} },
    { id: 'p-hidden', name: 'private-app', path: '~/code/private-app', exists: true, evidence: ['aasc-session'], counts: {} },
  ],
  resources: [
    summary(1),
    summary(2, { scope: 'project', projectId: 'p-shared', path: '~/code/shared-app/.claude/skills/skill-2' }),
    summary(3, { scope: 'project', projectId: 'p-hidden', path: '~/code/private-app/.claude/skills/skill-3' }),
  ],
  findings: [], coverage: [],
};

const fakeCatalog = { getCatalog: () => catalog, getOrStartCatalog: () => catalog } as unknown as ResourceCatalogService;

const cloud = { status: (): CloudStatus => ({
  connection: { backendOrigin: 'https://api.example.test', accountId: '5bce2a9c-7f8d-4ebc-9bec-d3cebfa00001', deviceId: 'd', deviceName: 'Mac', generation: 2 },
  state: 'connected', lastError: null,
}) } as unknown as CloudConnector;

const item = (n: number, over: Partial<SyncItem> = {}): SyncItem => ({
  resourceId: CLOUD_ID(n), catalogId: ID(n), name: `skill-${n}`, agent: 'claude', kind: 'skill', scope: 'global',
  state: 'local-changed', cloudVersion: 2, syncedVersion: 1, memory: false, ...over,
});

const syncStatus = vi.fn(async () => ({ items: [item(1), item(2, { scope: 'project' }), item(3, { scope: 'project' })], waiting: 3 }));
const syncNow = vi.fn(async (request: { only?: string[] }) => ({
  jobs: [{ id: 'job-1', kind: 'sync', state: 'queued', steps: [], createdAt: 0 }],
  skipped: [
    { resourceId: request.only?.[0] ?? CLOUD_ID(1), name: 'skills/skill-1', reason: 'Changed in both places' },
    // A memory dependency held back with a visible item, which the phone was never shown (security review, Dec 19).
    { resourceId: CLOUD_ID(3), name: 'memory/hidden-project', reason: 'Waits for memory OK' },
  ],
}));

async function serve(): Promise<string> {
  const deps: PhoneResourcesDeps = {
    catalog: () => fakeCatalog,
    usage: { counts: () => null } as never,
    sharedSessionIds: () => ['s-1'],
    sharedProjectPaths: () => [shared],
    cloud,
    cloudJobs: () => Promise.resolve({ syncStatus, syncNow } as never),
    cloudProjects: () => null,
    home,
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createPhoneProfile({
    phoneOf: (req) => (req.get('x-phone') ? 'phone-1234567890' : null),
    sharedProjectPaths: () => [shared], knownProjectPaths: () => [], isOpsTerminal: () => false, isSharedSession: () => false,
    sessionOfTerminal: () => null, terminalOfSession: () => null, foregroundProcess: () => null,
  }), createPhoneResourcesRouter(
    createPhoneResources(deps),
    (req) => !req.get('x-phone') && !req.get('x-remote'),
    (req) => (req.get('x-phone') ? 'phone-1234567890' : null),
  ));
  server = createServer(app);
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
}

const post = (base: string, body: unknown, headers: Record<string, string> = { 'x-phone': '1' }) =>
  fetch(`${base}/api/phone-resources/sync-now`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('Sync now from a phone (plan D13)', () => {
  it('is in the phone route table', () => {
    expect(phoneRuleFor('POST', '/phone-resources/sync-now')).toBe('allow');
  });

  it('moves only what the phone may see, with no conflict choice and no memory OK', async () => {
    const base = await serve();
    const read = await fetch(`${base}/api/phone-resources/sync`, { headers: { 'x-phone': '1' } });
    const { binding } = (await read.json()) as { binding: string };
    expect(binding).toMatch(/^[a-f0-9]{32}$/);
    syncNow.mockClear();
    const res = await post(base, { binding });
    expect(res.status).toBe(200);
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(syncNow.mock.calls[0][0]).toEqual({ only: [CLOUD_ID(1), CLOUD_ID(2)] });
    const body = (await res.json()) as { jobs: unknown[]; skipped: Array<{ name: string }> };
    expect(body.jobs).toEqual([{ id: 'job-1', kind: 'sync', state: 'queued' }]);
    expect(body.skipped.map((s) => s.name)).toEqual(['skill-1']);
  });

  it('refuses a stale connection name, a bad body, and a client that is neither the Mac nor a phone', async () => {
    const base = await serve();
    syncNow.mockClear();
    const stale = await post(base, { binding: 'a'.repeat(32) });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { code: string }).code).toBe('connection_changed');
    expect((await post(base, { binding: 'x', choices: {} })).status).toBe(400);
    expect((await post(base, { binding: 'a'.repeat(32) }, { 'x-remote': '1' })).status).toBe(403);
    expect(syncNow).not.toHaveBeenCalled();
  });
});
