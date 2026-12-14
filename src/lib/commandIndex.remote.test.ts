// fetchRemoteCommandIndex — another computer's `/` list for one of its sessions (Dec 14 2026).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fetchRemoteCommandIndex } from './commandIndex';

const entry = { name: 'punctuation-drill', description: '', cli: 'claude' as const, kind: 'skill' as const, source: 'project' as const };

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('fetchRemoteCommandIndex', () => {
  it("adds that computer's use counts and caches per computer, session and CLI", async () => {
    const load = vi.fn(async () => ({ entries: [entry], usage: { '/punctuation-drill': 4 } }));
    const a = await fetchRemoteCommandIndex('c1', 'sA', 'claude', load);
    expect(a).toEqual([{ ...entry, uses: 4 }]);
    await fetchRemoteCommandIndex('c1', 'sA', 'claude', load);
    expect(load).toHaveBeenCalledTimes(1);
    await fetchRemoteCommandIndex('c2', 'sA', 'claude', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('never caches "no answer", and never touches this Mac\'s /api/commands', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const load = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ entries: [entry], usage: {} });
    expect(await fetchRemoteCommandIndex('c1', 'sB', 'claude', load)).toEqual([]);
    expect(await fetchRemoteCommandIndex('c1', 'sB', 'claude', load)).toEqual([entry]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a failing loader gives an empty list and is asked again next time', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ entries: [entry], usage: {} });
    expect(await fetchRemoteCommandIndex('c1', 'sC', 'codex', load)).toEqual([]);
    expect((await fetchRemoteCommandIndex('c1', 'sC', 'codex', load))[0]?.cli).toBe('codex');
  });
});
