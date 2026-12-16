import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import BuiltinSeats from './BuiltinSeats';
import { useMcpStore } from '@/stores/mcpStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useSeatStarts } from '@/hooks/useBuiltinSeat';
import { buildStripItems } from '@/lib/sessionStrip';
import type { Session } from '@/types';

const row = (centralId: string, builtin: 'global' | 'agenda') => ({
  centralId, kind: builtin, scopeRef: null, cli: 'claude', sessionId: 's', toolsets: [], createdAt: 1, workerCount: 0, builtin,
});
const card = (id: string, centralId: string, kind: 'global' | 'agenda' | 'room', status = 'idle') =>
  ({ sessionId: id, status, terminalId: `t-${id}`, central: { centralId, kind, scopeRef: null } }) as unknown as Session;

const setup = () => {
  const onOpen = vi.fn();
  render(<BuiltinSeats onOpen={onOpen} />);
  return onOpen;
};

beforeEach(() => {
  useMcpStore.setState({ available: true, centrals: new Map() });
  useSessionStore.setState({ sessions: new Map() });
  useSeatStarts.setState({ starting: {}, errors: {} });
});
afterEach(() => vi.unstubAllGlobals());

describe('BuiltinSeats', () => {
  it('shows every seat when none runs (Dec 8 2026: Cleanup too), and none where a central cannot be started', () => {
    setup();
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Start Global with Claude', 'Start Global with Codex', 'Start Agenda with Claude', 'Start Cleanup with Claude', 'Start Cleanup with Codex',
    ]);
  });

  it('is not offered to a window that may not start one', () => {
    useMcpStore.setState({ available: false });
    setup();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('draws no row for a seat that runs, and one for a seat that ended', () => {
    useMcpStore.getState().applyCentrals([row('g', 'global'), row('a', 'agenda')]);
    useSessionStore.setState({ sessions: new Map([['1', card('1', 'g', 'global')], ['2', card('2', 'a', 'agenda', 'ended')]]) });
    setup();
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label')))
      .toEqual([
        'Start Agenda with Claude', 'Start Cleanup with Claude', 'Start Cleanup with Codex',
        'Start another Global with Claude', 'Start another Global with Codex',
      ]);
  });

  it('starts once however often it is pressed, then opens the session', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, sessionId: 'term-9' })));
    vi.stubGlobal('fetch', fetchMock);
    const onOpen = setup();
    const button = screen.getByRole('button', { name: 'Start Agenda with Claude' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button).toBeDisabled();
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('term-9'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/mcp/builtin/agenda/start', expect.objectContaining({ method: 'POST', body: '{"start":true,"cli":"claude"}' }));
  });

  it('says why it did not start and offers Retry', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'At capacity' }), { status: 500 })));
    const onOpen = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Start Global with Claude' }));
    expect(await screen.findByRole('button', { name: 'Retry Global with Claude' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Start Global session' })).toHaveAttribute('title', expect.stringContaining('At capacity'));
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('the CENTRAL frame', () => {
  const build = (filtered: Session[], keepCentral: boolean) =>
    buildStripItems({ filtered, all: filtered, rooms: [], mode: 'room', recentIds: [], showCentral: true, keepCentral, globalSeatId: 'g' })
      .find((i) => i.type === 'central');

  it('stays with no central only where the seats can be started', () => {
    expect(build([], true)).toBeTruthy();
    expect(build([], false)).toBeUndefined();
  });

  it('lists a central once: the card in its terminal, not one left from before', () => {
    const old = { ...card('old', 'a', 'agenda'), startedAt: 1 } as Session;
    const live = { ...card('new', 'a', 'agenda'), startedAt: 2 } as Session;
    const item = build([old, live], true);
    expect(item?.type === 'central' && item.sessions.map((s) => s.sessionId)).toEqual(['new']);
  });

  it('puts the global seat first, Agenda second', () => {
    const item = build([card('r', 'r', 'room'), card('x', 'x', 'global'), card('a', 'a', 'agenda'), card('g', 'g', 'global')], true);
    expect(item?.type === 'central' && item.sessions.map((s) => s.sessionId)).toEqual(['g', 'a', 'r', 'x']);
  });
});

// Dec 13 2026: Global and Cleanup show one start button per agent; each sends its own `cli`, so what is clicked is
// what starts (a bare Start once launched the server's remembered Codex under a "with Claude" tooltip).
describe('BuiltinSeats: choosing the agent', () => {
  it('every seat shows its agents as icon buttons (Dec 16 2026: Agenda too, Claude only), and no ▾ anywhere', () => {
    setup();
    expect(screen.getByRole('group', { name: 'Start Global session' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Start Cleanup session' })).toBeInTheDocument();
    const agenda = screen.getByRole('group', { name: 'Start Agenda session' });
    expect(within(agenda).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Start Agenda with Claude']);
    expect(within(agenda).getByRole('button').querySelector('svg')).not.toBeNull();
    // One agent: nothing to mark as the last one used.
    expect(within(agenda).getByRole('button')).toHaveAttribute('title', 'Start Agenda with Claude');
    expect(screen.queryByRole('button', { name: /another agent/ })).toBeNull();
  });

  it.each([['Claude', 'claude'], ['Codex', 'codex']] as const)('the %s button starts Global with %s and opens it', async (label, cli) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, sessionId: 'term-7' })));
    vi.stubGlobal('fetch', fetchMock);
    const onOpen = setup();
    fireEvent.click(screen.getByRole('button', { name: `Start Global with ${label}` }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('term-7'));
    expect(fetchMock).toHaveBeenCalledWith('/api/mcp/builtin/global/start', expect.objectContaining({ body: JSON.stringify({ start: true, cli }) }));
  });

  it('both buttons wait while one start is under way', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Start Global with Codex' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start Global with Claude' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Start Global with Codex' })).toBeDisabled();
  });

  it('marks the agent the seat last ran with, and none when it is not known', () => {
    useMcpStore.getState().applyCentrals([{ ...row('c', 'global'), cli: 'codex', builtin: 'cleanup' as never }]);
    setup();
    expect(screen.getByRole('button', { name: 'Start Cleanup with Codex' })).toHaveAttribute('title', 'Start Cleanup with Codex (last used)');
    expect(screen.getByRole('button', { name: 'Start Cleanup with Claude' })).toHaveAttribute('title', 'Start Cleanup with Claude');
    expect(screen.getByRole('button', { name: 'Start Global with Claude' })).toHaveAttribute('title', 'Start Global with Claude');
    expect(screen.getByRole('button', { name: 'Start Global with Codex' })).toHaveAttribute('title', 'Start Global with Codex');
  });
});

// Dec 16 2026: several Global centrals. While the Global seat runs, the frame offers one more in one click.
describe('BuiltinSeats: another Global', () => {
  const runGlobal = () => {
    useMcpStore.getState().applyCentrals([row('g', 'global')]);
    useSessionStore.setState({ sessions: new Map([['1', card('1', 'g', 'global')]]) });
  };

  it('is offered only while the Global seat runs', () => {
    setup();
    expect(screen.queryByRole('group', { name: 'Start another Global session' })).toBeNull();
    cleanup();
    runGlobal();
    setup();
    expect(screen.getByRole('group', { name: 'Start another Global session' })).toBeInTheDocument();
  });

  it.each([['Claude', 'claude'], ['Codex', 'codex']] as const)('the %s button starts another with %s and opens it', async (label, cli) => {
    runGlobal();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, sessionId: 'term-8' })));
    vi.stubGlobal('fetch', fetchMock);
    const onOpen = setup();
    fireEvent.click(screen.getByRole('button', { name: `Start another Global with ${label}` }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('term-8'));
    expect(fetchMock).toHaveBeenCalledWith('/api/mcp/builtin/global/another', expect.objectContaining({ method: 'POST', body: JSON.stringify({ another: true, cli }) }));
  });

  it('waits while one starts, and says why when it did not', async () => {
    runGlobal();
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    const onOpen = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Start another Global with Claude' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start another Global with Codex' })).toBeDisabled());
    answer(new Response(JSON.stringify({ ok: false, error: 'At capacity' }), { status: 500 }));
    expect(await screen.findByRole('button', { name: 'Retry another Global with Claude' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Start another Global session' })).toHaveAttribute('title', expect.stringContaining('At capacity'));
    expect(onOpen).not.toHaveBeenCalled();
  });
});
