// useSessionStrip with the rail tag cloud's project filter (Dec 24 2026): applied after the room filter, rooms AND
// projects both must match, and the search box narrows inside the chosen chips.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useSessionStrip } from './useSessionStrip';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';
import type { Session } from '@/types';

const session = (id: string, projectPath: string, title = `T ${id}`) => ({
  sessionId: id, title, projectName: id, projectPath, status: 'idle', cliSource: 'claude',
  startedAt: 1, lastActivityAt: 1,
}) as Session;

const all = new Map([
  ['a', session('a', '/w/app', 'alpha fix')],
  ['b', session('b', '/w/app', 'beta')],
  ['c', session('c', '/w/site', 'alpha docs')],
  ['d', session('d', '/w/site', 'delta')],
]);

const ids = (list: Session[]) => list.map((s) => s.sessionId).sort();

beforeEach(() => {
  useCentralFeatureStore.setState({ on: false });
  useUiStore.setState({ sessionSortMode: 'room', selectedRoomIds: new Set(), selectedProjectKeys: new Set() } as never);
  useRoomStore.setState({
    rooms: [
      { id: 'r1', name: 'XCLAUDE', sessionIds: ['a', 'c'], collapsed: false, createdAt: 0, roomIndex: 0 },
      { id: 'r2', name: 'Ops', sessionIds: ['b'], collapsed: false, createdAt: 0, roomIndex: 1 },
    ],
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  useRoomStore.setState({ rooms: [] });
});

describe('useSessionStrip project filter', () => {
  it('lists only the chosen projects; several = any of them', () => {
    useUiStore.setState({ selectedProjectKeys: new Set(['localhost|/w/site']) } as never);
    const { result, rerender } = renderHook(() => useSessionStrip(all, 'a'));
    expect(ids(result.current.filteredSessions)).toEqual(['c', 'd']);
    useUiStore.setState({ selectedProjectKeys: new Set(['localhost|/w/site', 'localhost|/w/app']) } as never);
    rerender();
    expect(ids(result.current.filteredSessions)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('rooms AND projects together: both must match', () => {
    useUiStore.setState({ selectedRoomIds: new Set(['r1']), selectedProjectKeys: new Set(['localhost|/w/app']) } as never);
    const { result } = renderHook(() => useSessionStrip(all, 'a'));
    expect(ids(result.current.filteredSessions)).toEqual(['a']);
  });

  it('the search box narrows inside the chosen chips', () => {
    useUiStore.setState({ selectedProjectKeys: new Set(['localhost|/w/site']) } as never);
    const { result } = renderHook(() => useSessionStrip(all, 'a', 'alpha'));
    expect(ids(result.current.matchedSessions)).toEqual(['c']);
  });

  it('the frames drawn hold only the filtered sessions', () => {
    useUiStore.setState({ selectedProjectKeys: new Set(['localhost|/w/app']) } as never);
    const { result } = renderHook(() => useSessionStrip(all, 'a'));
    const drawn = result.current.items.flatMap((item) =>
      item.type === 'room' ? item.sessions.map((s) => s.sessionId) : item.type === 'session' ? [item.session.sessionId] : []);
    expect(drawn.sort()).toEqual(['a', 'b']);
  });
});
