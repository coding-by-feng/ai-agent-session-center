// RemoteSessionPanel — another computer's shared session in this window's panel (Dec 3 2026), driven by a fake relay.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import type { RemoteRelayAPI, RemoteRelayEvent, RemoteRelaySession } from '@/types/electron';

const terminal = vi.hoisted(() => ({
  options: [] as Array<{ ws: unknown; remote?: boolean }>,
  attach: vi.fn(),
  detach: vi.fn(),
  output: vi.fn(),
  closed: vi.fn(),
  tap: null as import('@/hooks/useTerminal').TerminalInputTap | null,
  sendKeys: vi.fn(),
  scrollToBottom: vi.fn(),
}));
vi.mock('@/hooks/useTerminal', () => ({
  useTerminal: (opts: { ws: unknown; remote?: boolean }) => {
    terminal.options.push(opts);
    return {
      containerRef: { current: null },
      attach: terminal.attach,
      detach: terminal.detach,
      focusTerminal: () => {},
      setInputTap: (t: import('@/hooks/useTerminal').TerminalInputTap | null) => { terminal.tap = t; },
      getCaretRect: () => ({ left: 100, top: 500, bottom: 518 }),
      sendKeys: terminal.sendKeys,
      scrollToBottom: terminal.scrollToBottom,
      handleTerminalOutput: terminal.output,
      handleTerminalReady: vi.fn(),
      handleTerminalClosed: terminal.closed,
      handleTerminalGeometry: vi.fn(),
      handleTerminalCleared: vi.fn(),
    };
  },
}));
const openWindow = vi.hoisted(() => vi.fn());
vi.mock('./openRemoteSession', () => ({ openRemoteSession: openWindow }));

import RemoteSessionPanel from './RemoteSessionPanel';
import { remoteNotice as noticeFor } from '@/lib/remoteSessionNotice';
import { useRemoteViewStore } from '@/stores/remoteViewStore';

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const VIEW = { computerId: ID, computerName: 'Studio Mac', sessionId: 's1' };
const SESSION: RemoteRelaySession = {
  sessionId: 's1', title: 'Exmouth fix', projectName: 'exmouth', status: 'working', terminalId: 'term-9', cliSource: 'claude', lastActivityAt: 1,
};

function fakeRelay() {
  let listener: ((e: RemoteRelayEvent) => void) | null = null;
  const relay = {
    open: vi.fn(() => Promise.resolve(true)),
    close: vi.fn(() => Promise.resolve(true)),
    send: vi.fn(),
    onEvent: vi.fn((fn: (e: RemoteRelayEvent) => void) => {
      listener = fn;
      return () => { listener = null; };
    }),
  } satisfies RemoteRelayAPI;
  const emit = (e: RemoteRelayEvent) => act(() => { listener?.(e); });
  return { relay, emit };
}

const lastWs = () => terminal.options[terminal.options.length - 1]?.ws as { send(d: string): void } | null;

beforeEach(() => {
  terminal.options = [];
  terminal.tap = null;
  vi.clearAllMocks();
  useRemoteViewStore.setState({ shown: VIEW });
});

describe('RemoteSessionPanel', () => {
  it('opens the relay for that computer while shown, as a remote terminal, and lets go when gone', () => {
    const { relay } = fakeRelay();
    const { unmount } = render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    expect(relay.open).toHaveBeenCalledWith(ID);
    expect(screen.getByText('Connecting to Studio Mac…')).toBeInTheDocument();
    expect(terminal.options.every((o) => o.remote === true)).toBe(true);
    unmount();
    expect(relay.close).toHaveBeenCalledWith(ID);
  });

  it('once open, attaches the session\'s terminal and drives it through the relay', () => {
    const { relay, emit } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: ID, kind: 'state', state: 'open', message: null });
    emit({ id: ID, kind: 'sessions', sessions: [SESSION] });
    expect(terminal.attach).toHaveBeenCalledWith('term-9');
    expect(screen.getByText('Exmouth fix')).toBeInTheDocument();
    expect(screen.queryByText(/Connecting/)).not.toBeInTheDocument();
    const ws = lastWs();
    expect(ws).not.toBeNull();
    ws!.send('{"type":"terminal_subscribe","terminalId":"term-9"}');
    expect(relay.send).toHaveBeenCalledWith(ID, '{"type":"terminal_subscribe","terminalId":"term-9"}');
    emit({ id: ID, kind: 'frame', data: '{"type":"terminal_output","terminalId":"term-9","data":"aGk="}' });
    expect(terminal.output).toHaveBeenCalledWith('term-9', 'aGk=');
  });

  it('keeps both terminal streams live while away, without replay or cross-delivery', () => {
    const { relay, emit } = fakeRelay();
    const next = { ...VIEW, sessionId: 's2' };
    const { rerender } = render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: ID, kind: 'state', state: 'open', message: null });
    emit({ id: ID, kind: 'sessions', sessions: [SESSION, { ...SESSION, sessionId: 's2', title: 'Docs', terminalId: 'term-2' }] });
    const first = screen.getByRole('region', { name: 'Exmouth fix on Studio Mac' });
    rerender(<RemoteSessionPanel view={next} relay={relay} />);
    expect(first).not.toBeVisible();
    expect(screen.getByRole('region', { name: 'Docs on Studio Mac' })).toBeVisible();
    rerender(<RemoteSessionPanel view={null} relay={relay} />);
    expect(screen.queryByRole('region')).toBeNull();
    emit({ id: ID, kind: 'frame', data: '{"type":"terminal_output","terminalId":"term-9","data":"YXNk"}' });
    expect(terminal.output.mock.calls).toEqual([['term-9', 'YXNk']]);
    rerender(<RemoteSessionPanel view={{ ...VIEW }} relay={relay} />);
    expect(screen.getByRole('region', { name: 'Exmouth fix on Studio Mac' })).toBe(first);
    expect(relay.open).toHaveBeenCalledTimes(1);
    expect(relay.close).not.toHaveBeenCalled();
    expect(terminal.attach.mock.calls).toEqual([['term-9'], ['term-2']]);
    expect(screen.queryByText(/Connecting/)).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Terminal theme' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /scroll to bottom/i }));
    expect(terminal.scrollToBottom).toHaveBeenCalledOnce();
    emit({ id: ID, kind: 'removed', sessionId: 's1' });
    expect(screen.getByText(/no longer shares/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /scroll to bottom/i })).toBeNull();
    emit({ id: ID, kind: 'frame', data: '{"type":"terminal_output","terminalId":"term-9","data":"Yg=="}' });
    expect(terminal.output).toHaveBeenCalledOnce();
  });

  it('ignores another computer\'s events', () => {
    const { relay, emit } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: 'other', kind: 'state', state: 'open', message: null });
    expect(screen.getByText('Connecting to Studio Mac…')).toBeInTheDocument();
  });

  it('says when another device drives the session there', () => {
    const { relay, emit } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: ID, kind: 'state', state: 'open', message: null });
    emit({ id: ID, kind: 'sessions', sessions: [SESSION] });
    emit({ id: ID, kind: 'frame', data: '{"type":"control_denied","sessionId":"s1","terminalId":"term-9","by":"iPhone"}' });
    expect(screen.getByRole('status')).toHaveTextContent('iPhone is driving this session there. Your keys weren’t sent.');
  });

  it('a refused or unreachable computer shows its message and Try again, which asks again', () => {
    const { relay, emit } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: ID, kind: 'state', state: 'revoked', message: 'Studio Mac removed this computer.' });
    expect(screen.getByRole('alert')).toHaveTextContent('Studio Mac removed this computer.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(relay.close).toHaveBeenCalledTimes(1);
    expect(relay.open).toHaveBeenCalledTimes(2);
  });

  it('⧉ opens the whole dashboard in its own window; ✕ goes back to this computer', () => {
    const { relay } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    fireEvent.click(screen.getByRole('button', { name: "Open Studio Mac's dashboard" }));
    expect(openWindow).toHaveBeenCalledWith(ID, 'Studio Mac', 's1');
    fireEvent.click(screen.getByRole('button', { name: /^Close/ }));
    expect(useRemoteViewStore.getState().shown).toBeNull();
  });
});

describe('remoteNotice', () => {
  const base = {
    hasRelay: true, state: 'open' as const, message: null, computerName: 'Studio', sessionsLoaded: true,
    session: SESSION, terminalId: 'term-9', closed: false,
  };
  it('is null only when the terminal can be shown', () => {
    expect(noticeFor(base)).toBeNull();
    expect(noticeFor({ ...base, session: null })).toBe('Studio no longer shares this session.');
    expect(noticeFor({ ...base, terminalId: null })).toBe('This session has no terminal on Studio.');
    expect(noticeFor({ ...base, closed: true })).toBe('Its terminal closed on Studio.');
    expect(noticeFor({ ...base, sessionsLoaded: false })).toBe('Connecting to Studio…');
    expect(noticeFor({ ...base, state: 'offline', message: null })).toBe('Can’t reach Studio.');
    expect(noticeFor({ ...base, hasRelay: false })).toBe('This edition opens other computers in their own window.');
  });

  describe('the `/` list (Dec 14 2026)', () => {
    const midPrompt = { charBefore: ' ', lineBefore: '❯ make a collection ' };
    const typeInto = async (data: string) => {
      await act(async () => { for (const ch of data) terminal.tap!.onData(ch, midPrompt); });
    };
    const catalog = {
      entries: [{ name: 'punctuation-drill', description: 'On Studio Mac', cli: 'claude' as const, kind: 'skill' as const, source: 'project' as const }],
      usage: {},
    };

    it("lists that computer's skills for the session, asked through the relay, and types the pick there", async () => {
      const { relay, emit } = fakeRelay();
      const commands = vi.fn(async () => catalog);
      render(<RemoteSessionPanel view={VIEW} relay={{ ...relay, commands }} />);
      emit({ id: ID, kind: 'state', state: 'open', message: null });
      emit({ id: ID, kind: 'sessions', sessions: [SESSION] });
      expect(terminal.tap).not.toBeNull();
      await typeInto('/punc');
      expect(await screen.findByText('/punctuation-drill')).toBeInTheDocument();
      expect(commands).toHaveBeenCalledWith(ID, 's1', 'claude');
      act(() => { terminal.tap!.onKey({ key: 'Tab', type: 'keydown', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false } as KeyboardEvent); });
      expect(terminal.sendKeys).toHaveBeenCalledWith('tuation-drill ');
    });

    it('opens nothing when that computer has no answer, and has no list without the relay call or for other agents', async () => {
      const { relay, emit } = fakeRelay();
      const commands = vi.fn(async () => null);
      const { unmount } = render(<RemoteSessionPanel view={{ ...VIEW, sessionId: 's2' }} relay={{ ...relay, commands }} />);
      emit({ id: ID, kind: 'state', state: 'open', message: null });
      emit({ id: ID, kind: 'sessions', sessions: [{ ...SESSION, sessionId: 's2' }] });
      await typeInto('/punc');
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(screen.queryByRole('listbox')).toBeNull();
      unmount();

      terminal.tap = null;
      const plain = fakeRelay();
      const { unmount: off } = render(<RemoteSessionPanel view={VIEW} relay={plain.relay} />);
      plain.emit({ id: ID, kind: 'state', state: 'open', message: null });
      plain.emit({ id: ID, kind: 'sessions', sessions: [SESSION] });
      expect(terminal.tap).toBeNull();
      off();

      const other = fakeRelay();
      render(<RemoteSessionPanel view={VIEW} relay={{ ...other.relay, commands }} />);
      other.emit({ id: ID, kind: 'state', state: 'open', message: null });
      other.emit({ id: ID, kind: 'sessions', sessions: [{ ...SESSION, cliSource: 'opencode' }] });
      expect(terminal.tap).toBeNull();
    });
  });
});
