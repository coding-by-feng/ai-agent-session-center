// Restart a Claude session by itself after Claude Code updates (Dec 2 2026). `restart` is a mock: no test
// here reaches a real process or terminal.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  markUpdatePending, pendingUpdateRestarts, sweepUpdateRestarts, updateRestartRefusal,
  getUpdateRestartEnabled, setUpdateRestartEnabled, __resetUpdateRestartForTest,
  UPDATE_QUIET_MS, UPDATE_RESTARTS_PER_SWEEP, type UpdateRestartSession, type UpdateRestartDeps,
} from '../server/cliUpdateRestart.js';

const ID = '817bab25-ae5c-42d0-bd76-53209be605ed';
const NOW = 1_000_000_000;

const session = (over: Partial<UpdateRestartSession> = {}): UpdateRestartSession => ({
  sessionId: ID, status: 'waiting', terminalId: 'term-1', startupCommand: 'claude --model opus',
  lastActivityAt: NOW - UPDATE_QUIET_MS - 1, ...over,
} as UpdateRestartSession);

const ctx = (over: Partial<Parameters<typeof updateRestartRefusal>[1]> = {}) => ({
  now: NOW, bannerTerminalId: 'term-1', terminalRestartable: () => true, lastOutputAt: () => undefined,
  hasUnsentInput: () => false, isRestarting: () => false, ...over,
});

beforeEach(() => {
  process.env.AASC_CLI_UPDATE_RESTART_FILE = join(mkdtempSync(join(tmpdir(), 'aasc-upd-')), 'setting.json');
  __resetUpdateRestartForTest();
});

describe('updateRestartRefusal — when a marked session may restart', () => {
  it('restarts an idle Claude session that has been quiet', () => {
    expect(updateRestartRefusal(session(), ctx())).toBeNull();
    expect(updateRestartRefusal(session({ status: 'idle' }), ctx())).toBeNull();
  });

  it.each([
    ['busy', session({ status: 'working' })],
    ['busy', session({ status: 'prompting' })],
    ['busy', session({ status: 'approval' })],
    ['asking', session({ pendingRequest: { kind: 'question' } as never })],
    ['background-shells', session({ backgroundTaskCount: 1 })],
    ['recent', session({ lastActivityAt: NOW - 1_000 })],
  ])('waits (%s) and keeps it marked', (reason, s) => {
    expect(updateRestartRefusal(s, ctx())).toEqual({ reason, drop: false });
  });

  it('waits while something is typed and not sent, or the terminal just printed', () => {
    expect(updateRestartRefusal(session(), ctx({ hasUnsentInput: () => true }))).toEqual({ reason: 'typing', drop: false });
    expect(updateRestartRefusal(session(), ctx({ lastOutputAt: () => NOW - 5_000 }))).toEqual({ reason: 'recent', drop: false });
    expect(updateRestartRefusal(session(), ctx({ isRestarting: () => true }))).toEqual({ reason: 'restarting', drop: false });
  });

  it.each([
    ['ended', session({ status: 'ended' })],
    ['ended', session({ asleepAt: NOW })],
    ['restarted', session({ terminalId: 'term-2' })],
    ['floating', session({ isFloating: true })],
    ['not-claude', session({ startupCommand: 'codex --yolo' })],
    ['remote', session({ sshConfig: { host: 'box.lan', command: 'claude' } as never })],
    ['not-resumable', session({ sessionId: 'term-abc' })],
  ])('gives up for good (%s)', (reason, s) => {
    expect(updateRestartRefusal(s, ctx())).toEqual({ reason, drop: true });
  });

  it('gives up when the banner terminal is gone or behind tmux', () => {
    expect(updateRestartRefusal(session(), ctx({ terminalRestartable: () => false }))).toEqual({ reason: 'no-terminal', drop: true });
  });
});

describe('sweepUpdateRestarts', () => {
  const deps = (over: Partial<UpdateRestartDeps> = {}, sessions: Record<string, UpdateRestartSession> = { [ID]: session() }): UpdateRestartDeps => ({
    getSession: (id) => sessions[id], terminalRestartable: () => true, lastOutputAt: () => undefined,
    hasUnsentInput: () => false, isRestarting: () => false, restart: vi.fn(async () => true), now: () => NOW, ...over,
  });

  it('restarts a marked session once, then forgets it', async () => {
    markUpdatePending(ID, 'term-1');
    const d = deps();
    expect(await sweepUpdateRestarts(d)).toEqual([ID]);
    expect(d.restart).toHaveBeenCalledWith(ID);
    expect(pendingUpdateRestarts().size).toBe(0);
    expect(await sweepUpdateRestarts(d)).toEqual([]);
    expect(d.restart).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a session that never printed the banner', async () => {
    const d = deps();
    expect(await sweepUpdateRestarts(d)).toEqual([]);
    expect(d.restart).not.toHaveBeenCalled();
  });

  it('keeps a busy session marked and restarts it once it is idle', async () => {
    markUpdatePending(ID, 'term-1');
    const sessions = { [ID]: session({ status: 'working' }) };
    const d = deps({}, sessions);
    expect(await sweepUpdateRestarts(d)).toEqual([]);
    expect(pendingUpdateRestarts().has(ID)).toBe(true);
    sessions[ID] = session();
    expect(await sweepUpdateRestarts(d)).toEqual([ID]);
  });

  it('does not retry a refused restart in a loop', async () => {
    markUpdatePending(ID, 'term-1');
    const d = deps({ restart: vi.fn(async () => false) });
    expect(await sweepUpdateRestarts(d)).toEqual([]);
    expect(pendingUpdateRestarts().size).toBe(0);
  });

  it(`restarts at most ${UPDATE_RESTARTS_PER_SWEEP} sessions per sweep`, async () => {
    const ids = ['a', 'b', 'c'].map((c) => ID.replace(/^8/, c));
    const sessions = Object.fromEntries(ids.map((id, i) => [id, session({ sessionId: id, terminalId: `term-${i}` })]));
    ids.forEach((id, i) => markUpdatePending(id, `term-${i}`));
    const d = deps({}, sessions);
    expect(await sweepUpdateRestarts(d)).toHaveLength(UPDATE_RESTARTS_PER_SWEEP);
    expect(await sweepUpdateRestarts(d)).toHaveLength(ids.length - UPDATE_RESTARTS_PER_SWEEP);
  });

  it('restarts nothing while the setting is off', async () => {
    markUpdatePending(ID, 'term-1');
    const d = deps({ enabled: () => false });
    expect(await sweepUpdateRestarts(d)).toEqual([]);
    expect(d.restart).not.toHaveBeenCalled();
  });
});

describe('the setting', () => {
  it('is on by default and saves a change', () => {
    expect(getUpdateRestartEnabled()).toBe(true);
    setUpdateRestartEnabled(false);
    expect(getUpdateRestartEnabled()).toBe(false);
    expect(JSON.parse(readFileSync(process.env.AASC_CLI_UPDATE_RESTART_FILE!, 'utf8'))).toEqual({ enabled: false });
    __resetUpdateRestartForTest();
    expect(getUpdateRestartEnabled()).toBe(false);
  });
});
