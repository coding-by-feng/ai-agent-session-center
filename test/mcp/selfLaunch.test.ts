// test/mcp/selfLaunch.test.ts — which launches get a `self` seat (Dec 10 2026), and the "Give every session AASC tools"
// setting: on by default with central sessions on, saved beside the central-sessions choice without clobbering it, and
// applied at the next launch (no restart).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { centrals } from '../../server/mcp/centrals.js';
import { config } from '../../server/serverConfig.js';
import { releaseSelfSeat, selfWiringFor, selfWiringOn } from '../../server/mcp/launch.js';
import {
  __resetCentralSessionsForTest,
  __resetMcpPortForTest,
  everySessionSetting,
  selfReachNow,
  setEverySessionReach,
  isEverySessionEnabled,
  setCentralSessionsEnabled,
  setEverySessionEnabled,
  setMcpPort,
} from '../../server/mcp/runtime.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));
vi.mock('../../server/centralBook.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/centralBook.js')>()),
  keepCentral: vi.fn(),
}));

const PORT = 4567;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'self-seat-'));
  process.env.AASC_CENTRAL_SESSIONS_FILE = join(dir, 'central-sessions.json');
  __resetCentralSessionsForTest();
  config.mcp = { enabled: true };
  setMcpPort(PORT);
});

afterEach(() => {
  for (const id of ['term-a', 'term-b', 'term-c']) releaseSelfSeat(id);
  __resetMcpPortForTest();
  __resetCentralSessionsForTest();
  delete process.env.AASC_CENTRAL_SESSIONS_FILE;
  rmSync(dir, { recursive: true, force: true });
});

describe('the setting', () => {
  it('is on by default while central sessions are on, and off with them', () => {
    expect(isEverySessionEnabled()).toBe(true);
    config.mcp = { enabled: false };
    expect(isEverySessionEnabled()).toBe(false);
  });

  it('applies at once, and is saved beside the central-sessions choice without clobbering either', () => {
    setCentralSessionsEnabled(true);
    setEverySessionEnabled(false);
    expect(isEverySessionEnabled()).toBe(false);
    expect(everySessionSetting()).toEqual({ enabled: false, reach: 'project' });
    expect(JSON.parse(readFileSync(process.env.AASC_CENTRAL_SESSIONS_FILE!, 'utf8'))).toEqual({ enabled: true, everySession: false });
    setCentralSessionsEnabled(false);
    expect(JSON.parse(readFileSync(process.env.AASC_CENTRAL_SESSIONS_FILE!, 'utf8'))).toEqual({ enabled: false, everySession: false });
  });

  it('reaches its project by default, keeps a saved reach beside the rest, and reaches only itself when off or unreadable', () => {
    const file = process.env.AASC_CENTRAL_SESSIONS_FILE!;
    expect(selfReachNow()).toBe('project');
    setEverySessionReach('all');
    setEverySessionEnabled(true);
    expect(selfReachNow()).toBe('all');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ everySession: true, everySessionReach: 'all' });
    setEverySessionEnabled(false);
    expect(selfReachNow()).toBe('self');
    expect(everySessionSetting()).toEqual({ enabled: false, reach: 'all' });
    writeFileSync(file, JSON.stringify({ everySession: true, everySessionReach: 'the-whole-world' }));
    expect(selfReachNow()).toBe('self');
  });
});

describe('selfWiringFor', () => {
  it('mints a seat on this terminal for a plain local launch, and the typed line finds it later', () => {
    const wiring = selfWiringFor({}, 'local', 'term-a', 'claude');
    expect(wiring).toEqual({ port: PORT, token: expect.any(String) });
    const seat = centrals.byTerminal('term-a');
    expect(seat).toMatchObject({ kind: 'self', scopeRef: 'term-a', token: wiring!.token });
    expect(selfWiringOn('term-a')).toEqual(wiring);
    expect(centrals.list()).toEqual([]);
  });

  it('a shell spawned for a later typed line (resume, fork) gets one too; a Codex line is minted as Codex', () => {
    expect(selfWiringFor({}, 'local', 'term-a', '')).not.toBeNull();
    selfWiringFor({}, 'local', 'term-b', 'codex --yolo');
    expect(centrals.byTerminal('term-b')?.cli).toBe('codex');
  });

  it('is nothing for a central, an ops shell, a floating popup, tmux, a remote host or the Agenda folder', () => {
    expect(selfWiringFor({ central: { centralId: 'c', kind: 'global', scopeRef: null } }, 'local', 'term-a', 'claude')).toBeNull();
    expect(selfWiringFor({ isOps: true }, 'local', 'term-a', '')).toBeNull();
    expect(selfWiringFor({ isFloating: true }, 'local', 'term-a', 'claude')).toBeNull();
    expect(selfWiringFor({}, 'tmux', 'term-a', 'claude')).toBeNull();
    expect(selfWiringFor({}, 'remote', 'term-a', 'claude')).toBeNull();
    expect(centrals.byTerminal('term-a')).toBeNull();
  });

  it('is nothing with the setting off, or before the port is known', () => {
    setEverySessionEnabled(false);
    expect(selfWiringFor({}, 'local', 'term-a', 'claude')).toBeNull();
    setEverySessionEnabled(true);
    __resetMcpPortForTest();
    expect(selfWiringFor({}, 'local', 'term-a', 'claude')).toBeNull();
    expect(centrals.byTerminal('term-a')).toBeNull();
  });

  it('a second spawn on a terminal id replaces nothing: one seat per terminal; release revokes it', () => {
    const first = selfWiringFor({}, 'local', 'term-c', 'claude');
    expect(selfWiringFor({}, 'local', 'term-c', 'claude')).toEqual(first);
    releaseSelfSeat('term-c');
    expect(centrals.byTerminal('term-c')).toBeNull();
    expect(selfWiringOn('term-c')).toBeNull();
  });
});
