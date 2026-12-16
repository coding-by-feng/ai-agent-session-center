import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BuiltinSeats from './BuiltinSeats';
import { useMcpStore } from '@/stores/mcpStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useSeatStarts } from '@/hooks/useBuiltinSeat';
import { useEnabledAgentsStore } from '@/stores/enabledAgentsStore';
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
  // Read already (so no test's fetch sees GET /api/config): OpenCode is off unless a test turns it on.
  useEnabledAgentsStore.setState({ enabledClis: [] });
});
afterEach(() => vi.unstubAllGlobals());

// Dec 16 2026 (v2): CENTRAL has one + in its header. It starts a Global central with Claude or Codex: the Global seat
// when it is not running, else one more ("Global 2"…), as many as wanted. Agenda and Cleanup have no start rows here
// (Agenda starts from the AGENDA tab's Ask Agenda button).
describe('BuiltinSeats: the + menu', () => {
  const runGlobal = (cli = 'claude') => {
    useMcpStore.getState().applyCentrals([{ ...row('g', 'global'), cli }]);
    useSessionStore.setState({ sessions: new Map([['1', card('1', 'g', 'global')]]) });
  };
  const items = () => screen.getAllByRole('menuitem').map((b) => b.textContent);
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'New Global central' }));

  it('is one + button, with no Agenda, Cleanup or per-agent rows', () => {
    setup();
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['New Global central']);
    expect(screen.queryByText('Agenda')).toBeNull();
    expect(screen.queryByText('Cleanup')).toBeNull();
  });

  it('is not offered to a window that may not start one', () => {
    useMcpStore.setState({ available: false });
    setup();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers Claude and Codex, the agent the Global seat last ran with first', () => {
    setup();
    open();
    expect(items()).toEqual(['Claude', 'Codex']);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  });

  it('lists Codex first when the Global seat last ran Codex', () => {
    runGlobal('codex');
    setup();
    open();
    expect(items()).toEqual(['Codex', 'Claude']);
  });

  it.each([['Claude', 'claude'], ['Codex', 'codex']] as const)('with no Global running, %s starts the Global seat and opens it', async (label, cli) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, sessionId: 'term-7' })));
    vi.stubGlobal('fetch', fetchMock);
    const onOpen = setup();
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('term-7'));
    expect(fetchMock).toHaveBeenCalledWith('/api/mcp/builtin/global/start', expect.objectContaining({ body: JSON.stringify({ start: true, cli }) }));
  });

  it.each([['Claude', 'claude'], ['Codex', 'codex']] as const)('with the Global running, %s starts one more and opens it', async (label, cli) => {
    runGlobal();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, sessionId: 'term-8' })));
    vi.stubGlobal('fetch', fetchMock);
    const onOpen = setup();
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('term-8'));
    expect(fetchMock).toHaveBeenCalledWith('/api/mcp/builtin/global/another', expect.objectContaining({ method: 'POST', body: JSON.stringify({ another: true, cli }) }));
  });

  // Dec 17 2026: OpenCode can run a central too; offered once its hooks are on (Settings → Hooks → Agents), as in
  // every other launch menu, because an OpenCode started without them never links to its card.
  describe('OpenCode', () => {
    const enable = () => useEnabledAgentsStore.setState({ enabledClis: ['opencode'] });

    it('is not offered while OpenCode is off', () => {
      setup();
      open();
      expect(items()).toEqual(['Claude', 'Codex']);
    });

    it('is offered with its brand mark once OpenCode is on', () => {
      enable();
      setup();
      open();
      expect(items()).toEqual(['Claude', 'Codex', 'OpenCode']);
      const item = screen.getByRole('menuitem', { name: 'OpenCode' });
      expect(item.querySelector('svg rect[stroke="#9aa4b2"]')).not.toBeNull();
    });

    it('lists OpenCode first when the Global seat last ran it', () => {
      enable();
      runGlobal('opencode');
      setup();
      open();
      expect(items()).toEqual(['OpenCode', 'Claude', 'Codex']);
    });

    it('starts the Global seat with OpenCode, or one more when it runs', async () => {
      enable();
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, sessionId: 'term-9' })));
      vi.stubGlobal('fetch', fetchMock);
      const onOpen = setup();
      open();
      fireEvent.click(screen.getByRole('menuitem', { name: 'OpenCode' }));
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith('term-9'));
      expect(fetchMock).toHaveBeenCalledWith('/api/mcp/builtin/global/start', expect.objectContaining({ body: JSON.stringify({ start: true, cli: 'opencode' }) }));
    });

    it('starts one more with OpenCode while the Global runs', async () => {
      enable();
      runGlobal();
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, sessionId: 'term-10' })));
      vi.stubGlobal('fetch', fetchMock);
      const onOpen = setup();
      open();
      fireEvent.click(screen.getByRole('menuitem', { name: 'OpenCode' }));
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith('term-10'));
      expect(fetchMock).toHaveBeenCalledWith('/api/mcp/builtin/global/another', expect.objectContaining({ body: JSON.stringify({ another: true, cli: 'opencode' }) }));
    });
  });

  it('holds the + while one starts, and says why when it did not', async () => {
    runGlobal();
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    const onOpen = setup();
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Claude' }));
    const plus = screen.getByRole('button', { name: 'New Global central' });
    await waitFor(() => expect(plus).toHaveAttribute('aria-busy', 'true'));
    expect(plus).toHaveAttribute('aria-disabled', 'true');
    answer(new Response(JSON.stringify({ ok: false, error: 'At capacity' }), { status: 500 }));
    await waitFor(() => expect(plus).not.toHaveAttribute('aria-busy'));
    expect(plus).toHaveAttribute('title', expect.stringContaining('At capacity'));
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
