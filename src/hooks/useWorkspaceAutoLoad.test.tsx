import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceAutoLoad } from './useWorkspaceAutoLoad';
import RestorePickerModal from '@/components/modals/RestorePickerModal';
import { useWsStore } from '@/stores/wsStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';
import { dismissInterrupted, getInterruptedOffer } from '@/lib/interruptedRestore';
import { isContinuing, releaseContinue } from '@/lib/continuingSessions';
import { noteContinued, setAutoResumeAll, setContinueWorking } from '@/lib/restoreChoices';

function Harness() { useWorkspaceAutoLoad(); return <RestorePickerModal />; }
const requests: string[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  requests.length = 0;
  useWsStore.setState({ connected: true, snapshotReceived: true });
  useSessionStore.setState({ sessions: new Map([['live-conversation', { sessionId: 'live-conversation', terminalId: 'live-pty' } as Session]]) });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    requests.push(url);
    if (url.endsWith('restore-claim')) return { ok: true, json: async () => ({ granted: true }) };
    if (url.endsWith('/load')) return { ok: true, json: async () => ({ version: 1, exportedAt: Date.now(), rooms: [], sessions: [{ originalSessionId: 'term-stale', title: 'Saved Claude', sshConfig: { command: 'claude' } }] }) };
    return { ok: true, json: async () => ({ success: true, data: [] }) };
  }));
});
afterEach(() => { cleanup(); document.querySelector('meta[name="aasc-hosted-parent"]')?.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('keeps hosted live conversations intact without claiming or showing the destructive snapshot picker, including reconnect', async () => {
  const meta = document.createElement('meta'); meta.name = 'aasc-hosted-parent'; meta.content = 'https://xclaude.dev'; document.head.append(meta);
  render(<Harness />);
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  act(() => useWsStore.setState({ connected: false }));
  act(() => useWsStore.setState({ connected: true }));
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(requests).toEqual([]);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(useSessionStore.getState().sessions.get('live-conversation')?.terminalId).toBe('live-pty');
});

it('still offers snapshot recovery for an ordinary standalone desktop', async () => {
  render(<Harness />);
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(requests).toContain('/api/workspace/restore-claim');
  expect(requests).toContain('/api/workspace/load');
  expect(screen.getByRole('dialog', { name: 'Restore workspace' })).toBeInTheDocument();
  expect(requests).not.toContain('/api/sessions/clear-all');
});

describe('sessions that were working', () => {
  let n = 0;
  const row = (id: string, status: string, over: object = {}) => ({ originalSessionId: id, title: id, status, sshConfig: { host: 'localhost', port: 22, username: 'me', command: 'claude', workingDir: `/w/${id}` }, ...over });
  /** Restores this save and says which terminals go on by themselves and which are asked about. */
  async function restore(save: object, answer?: () => void) {
    n = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('restore-claim')) return { ok: true, status: 200, json: async () => ({ granted: true }) };
      if (url.endsWith('/workspace/load')) return { ok: true, status: 200, json: async () => ({ version: 1, exportedAt: 5, rooms: [], ...save }) };
      if (url.endsWith('/api/terminals')) { n += 1; return { ok: true, status: 200, json: async () => ({ ok: true, terminalId: `t${n}` }) }; }
      if (url.endsWith('/api/sessions')) return { ok: true, status: 200, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ ok: true, success: true, data: [] }) };
    }));
    useSessionStore.setState({ sessions: new Map() });
    render(<Harness />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    if (answer) act(answer);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    const all = Array.from({ length: n }, (_, i) => `t${i + 1}`);
    return { made: n, going: all.filter(isContinuing).length, asked: getInterruptedOffer()?.items.map((i) => i.title) ?? [] };
  }
  const click = (name: RegExp) => () => screen.getByRole('button', { name }).click();
  const two = [row('one', 'working'), row('two', 'idle')];
  beforeEach(() => localStorage.clear());
  afterEach(() => { dismissInterrupted(); for (let i = 1; i < 9; i += 1) releaseContinue(`t${i}`); localStorage.clear(); });

  it('go on without a second question after a normal quit', async () => {
    expect(await restore({ closedCleanly: true, sessions: two }, click(/Resume selected/))).toEqual({ made: 2, going: 1, asked: [] });
  });
  it('are asked about after a crash', async () => {
    expect(await restore({ sessions: two }, click(/Resume all/))).toEqual({ made: 2, going: 0, asked: ['one'] });
  });
  it('are left alone, unasked, when the person took the tick off', async () => {
    setContinueWorking(false);
    expect(await restore({ closedCleanly: true, sessions: two }, click(/Resume all/))).toEqual({ made: 2, going: 0, asked: [] });
  });
  it('are asked about when only the pinned ones came back', async () => {
    const sessions = [row('one', 'working', { pinned: true }), row('two', 'working')];
    expect(await restore({ closedCleanly: true, sessions }, click(/Resume nothing/))).toEqual({ made: 1, going: 0, asked: ['one'] });
  });
  it('follow the setting when nothing is asked at the start', async () => {
    setAutoResumeAll(true);
    expect(await restore({ closedCleanly: true, sessions: two })).toEqual({ made: 2, going: 1, asked: [] });
  });
  it('are asked about when the same save comes back after a crash', async () => {
    noteContinued({ exportedAt: 5 });
    setAutoResumeAll(true);
    expect(await restore({ closedCleanly: true, sessions: two })).toMatchObject({ going: 0, asked: ['one'] });
  });
  it('are asked about when that setting is off', async () => {
    setAutoResumeAll(true);
    setContinueWorking(false);
    expect(await restore({ closedCleanly: true, sessions: two })).toMatchObject({ going: 0, asked: ['one'] });
  });
});
