// The phone's commands list (Dec 27 2026): the last one at once, the Mac's when it comes; gone once the Mac refuses it.
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchCommandIndex, invalidateCommandIndex } from '@/lib/commandIndex';
import { clearLists } from '@/lib/phoneListCache';
import { keptCommands, refreshPhoneCommands } from '@/lib/phoneCommands';
import { usePhoneCommandIndex } from './usePhoneCommandIndex';

const entry = (name: string, extra: object = {}) => ({ name, description: `About ${name}`, cli: 'claude', kind: 'skill', source: 'global', sourcePath: `/Users/me/.claude/skills/${name}`, ...extra });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let commands: () => Response | Promise<Response>;
const asked: string[] = [];

const app = vi.hoisted(() => ({ native: false }));
vi.mock('@/lib/platform', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/platform')>()), isNativeMobileApp: () => app.native }));

/** As after a page reload, or 30 s: nothing in memory, only what is on the phone. */
const reload = () => { for (const p of ['/p', '/q', null]) { invalidateCommandIndex('claude', p); invalidateCommandIndex('codex', p); } };
const names = (r: { current: { entries: { name: string }[] } }) => r.current.entries.map((e) => e.name);

beforeEach(() => {
  app.native = false;
  localStorage.clear();
  reload();
  asked.length = 0;
  commands = () => reply({ entries: [entry('rar')], usage: { '/rar': 3 } });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!url.startsWith('/api/commands')) return reply({ entries: [] });
    asked.push(url);
    return commands();
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('usePhoneCommandIndex', () => {
  it('shows the last list in the first render, then the Mac’s', async () => {
    await refreshPhoneCommands('claude', '/p');
    reload();
    let answer: (r: Response) => void = () => {};
    commands = () => new Promise<Response>((resolve) => { answer = resolve; });
    const { result } = renderHook(() => usePhoneCommandIndex('claude', '/p', true));
    expect(names(result)).toEqual(['rar']);
    expect(result.current).toMatchObject({ loading: false, failed: false });
    expect(result.current.entries[0].uses).toBe(3);
    await waitFor(() => expect(asked).toHaveLength(2));
    await act(async () => answer(reply({ entries: [entry('rar'), entry('new')] })));
    await waitFor(() => expect(names(result)).toEqual(['rar', 'new']));
  });

  it('is loading, then lists, the first time', async () => {
    const { result } = renderHook(() => usePhoneCommandIndex('claude', '/p', true));
    expect(result.current).toMatchObject({ entries: [], loading: true, failed: false });
    await waitFor(() => expect(names(result)).toEqual(['rar']));
    expect(result.current.loading).toBe(false);
  });

  it('asks for nothing until wanted', () => {
    renderHook(() => usePhoneCommandIndex('claude', '/p', false));
    expect(asked).toHaveLength(0);
  });

  it('never shows another project’s or CLI’s list', async () => {
    await refreshPhoneCommands('claude', '/mine');
    // Requests left unanswered stay in flight, so these keys are used in this test only.
    commands = () => new Promise<Response>(() => {});
    expect(renderHook(() => usePhoneCommandIndex('claude', '/other', true)).result.current.entries).toEqual([]);
    expect(renderHook(() => usePhoneCommandIndex('codex', '/mine', true)).result.current.entries).toEqual([]);
  });

  it('keeps the last list while the Mac can’t be reached', async () => {
    await refreshPhoneCommands('claude', '/p');
    reload();
    commands = () => Promise.reject(new TypeError('Load failed'));
    const { result } = renderHook(() => usePhoneCommandIndex('claude', '/p', true));
    await waitFor(() => expect(asked).toHaveLength(2));
    await act(async () => {});
    expect(names(result)).toEqual(['rar']);
    expect(result.current.failed).toBe(false);
  });

  it.each([403, 404])('forgets that list once the Mac refuses it (%i)', async (status) => {
    await refreshPhoneCommands('claude', '/p');
    await refreshPhoneCommands('claude', '/q');
    reload();
    commands = () => reply({ error: 'Not found' }, status);
    const { result } = renderHook(() => usePhoneCommandIndex('claude', '/p', true));
    await waitFor(() => expect(result.current).toMatchObject({ entries: [], failed: true }));
    expect(keptCommands('claude', '/p')).toBeNull();
    expect(keptCommands('claude', '/q')).not.toBeNull();
  });

  it('forgets every list once the phone is signed out (401)', async () => {
    await refreshPhoneCommands('claude', '/p');
    await refreshPhoneCommands('claude', '/q');
    reload();
    commands = () => reply({ error: 'Unauthorized' }, 401);
    await refreshPhoneCommands('claude', '/p');
    expect(keptCommands('claude', '/q')).toBeNull();
  });

  it('keeps them in the phone app when only the one-hour sign-in ran out, but not a list it may not see', async () => {
    app.native = true;
    await refreshPhoneCommands('claude', '/p');
    reload();
    commands = () => reply({ error: 'Unauthorized' }, 401);
    expect((await refreshPhoneCommands('claude', '/p'))?.map((e) => e.name)).toEqual(['rar']);
    commands = () => reply({ error: 'Not found' }, 404);
    expect(await refreshPhoneCommands('claude', '/p')).toEqual([]);
    expect(keptCommands('claude', '/p')).toBeNull();
  });

  it('hears of a refusal on a request someone else started', async () => {
    await refreshPhoneCommands('claude', '/p');
    reload();
    let answer: (r: Response) => void = () => {};
    commands = () => new Promise<Response>((resolve) => { answer = resolve; });
    const other = fetchCommandIndex('claude', '/p');
    const mine = refreshPhoneCommands('claude', '/p');
    answer(reply({ error: 'Not found' }, 404));
    expect(await other).toEqual([]);
    expect(await mine).toEqual([]);
    expect(keptCommands('claude', '/p')).toBeNull();
  });

  it('keeps no answer that was asked for before a sign-out', async () => {
    let answer: (r: Response) => void = () => {};
    commands = () => new Promise<Response>((resolve) => { answer = resolve; });
    const late = refreshPhoneCommands('claude', '/p');
    clearLists();
    answer(reply({ entries: [entry('rar')] }));
    await late;
    expect(keptCommands('claude', '/p')).toBeNull();
  });

  it('shows a list kept since a failure, once wanted again', async () => {
    commands = () => Promise.reject(new TypeError('Load failed'));
    const { result, rerender } = renderHook(({ on }) => usePhoneCommandIndex('claude', '/q', on), { initialProps: { on: true } });
    await waitFor(() => expect(result.current).toMatchObject({ failed: true, loading: false }));
    rerender({ on: false });
    commands = () => reply({ entries: [entry('rar')] });
    await refreshPhoneCommands('claude', '/q');
    rerender({ on: true });
    expect(names(result)).toEqual(['rar']);
  });

  it('keeps no file path on the phone', async () => {
    await refreshPhoneCommands('claude', '/p');
    expect(JSON.stringify(Object.values({ ...localStorage }))).not.toContain('.claude/skills');
  });
});
