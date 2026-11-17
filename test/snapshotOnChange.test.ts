/**
 * The restart snapshot is written only when it changed (Nov 2026).
 *
 * It used to be serialized and written every 10 s whatever had happened: a megabyte of disk writes
 * every ten seconds on an idle server with many sessions. Nothing reads `savedAt`, so skipping an
 * identical write loses nothing.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, afterAll } from 'vitest';

const dataDir = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const previous = process.env.APP_USER_DATA;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-snapshot-change-'));
  process.env.APP_USER_DATA = dir;
  return { dir, previous };
});

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []), insertFullPrompt: vi.fn(),
}));
vi.mock('../server/wsManager.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../server/wsManager.js')>();
  return { ...mod, broadcast: vi.fn() };
});
vi.mock('../server/processMonitor.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../server/processMonitor.js')>();
  return { ...mod, startMonitoring: vi.fn(), stopMonitoring: vi.fn(), startExternalDiscovery: vi.fn() };
});

const START = 1_800_000_000_000;
vi.useFakeTimers({ now: START });
const { handleEvent, saveSnapshot } = await import('../server/sessionStore.js');

const FILE = join(dataDir.dir, 'data', 'sessions-snapshot.json');
const read = () => JSON.parse(readFileSync(FILE, 'utf8')) as { savedAt: number; mqOffset: number; sessions: Record<string, { status: string }> };
const hook = (event: string, extra: Record<string, unknown> = {}) =>
  handleEvent({ session_id: 'snap-change-1', hook_event_name: event, cwd: '/tmp/snap', tty_path: '/dev/ttys009', ...extra });

afterAll(() => {
  vi.useRealTimers();
  if (dataDir.previous === undefined) delete process.env.APP_USER_DATA; else process.env.APP_USER_DATA = dataDir.previous;
  rmSync(dataDir.dir, { recursive: true, force: true });
});

describe('the restart snapshot', () => {
  it('is written when a session changed', () => {
    hook('SessionStart');
    saveSnapshot(100);
    expect(read().savedAt).toBe(START);
    expect(read().sessions['snap-change-1']).toBeDefined();
    expect(read().mqOffset).toBe(100);
  });

  it('is not written again while nothing changed', () => {
    vi.setSystemTime(START + 10_000);
    saveSnapshot(100);
    vi.setSystemTime(START + 20_000);
    saveSnapshot(); // the shutdown path passes no offset
    expect(read().savedAt).toBe(START);
  });

  it('is written again after the next change, whole and readable', () => {
    vi.setSystemTime(START + 30_000);
    hook('UserPromptSubmit', { prompt: 'do the thing' });
    saveSnapshot(100);
    const snap = read();
    expect(snap.savedAt).toBe(START + 30_000);
    expect(snap.sessions['snap-change-1'].status).toBe('prompting');
  });

  it('counts a new queue offset as a change (a restart must not re-read old hooks)', () => {
    vi.setSystemTime(START + 40_000);
    saveSnapshot(250);
    expect(read().savedAt).toBe(START + 40_000);
    expect(read().mqOffset).toBe(250);
  });

  it('is written again when the file has gone', () => {
    rmSync(FILE);
    vi.setSystemTime(START + 50_000);
    saveSnapshot(250);
    expect(existsSync(FILE)).toBe(true);
    expect(read().savedAt).toBe(START + 50_000);
  });
});
