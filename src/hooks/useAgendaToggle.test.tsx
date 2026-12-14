// ⇧⌘A / Ctrl+Shift+A: to AGENDA from anywhere, and back to exactly where it was pressed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import type { Session } from '@/types';
import { useAgendaToggle } from './useAgendaToggle';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useAgendaStore } from '@/stores/agendaStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useShortcutStore } from '@/stores/shortcutStore';
import { useUiStore } from '@/stores/uiStore';
import { buildBindings, isMac } from '@/lib/shortcutKeys';

const KEY = isMac ? { key: 'a', shiftKey: true, metaKey: true } : { key: 'A', shiftKey: true, ctrlKey: true };
const press = (el: Element = document.body) => act(() => { fireEvent.keyDown(el, KEY); });
const at = () => screen.getByTestId('at').textContent;
const panel = () => ({ id: useSessionStore.getState().selectedSessionId, min: useUiStore.getState().detailPanelMinimized });

function Harness() {
  useKeyboardShortcuts();
  useAgendaToggle();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="at">{pathname + search}</span>
      <input aria-label="field" />
      <div className="xterm"><textarea aria-label="term" /></div>
      <button onClick={() => void navigate('/queue')}>queue</button>
      <button onClick={() => void navigate('/agenda')}>agenda</button>
    </>
  );
}
const show = (path: string) => render(<MemoryRouter initialEntries={[path]}><Harness /></MemoryRouter>);
const fetchTasks = vi.fn(async () => {});

beforeEach(() => {
  fetchTasks.mockClear();
  useAgendaStore.setState({ fetchTasks });
  useShortcutStore.setState({ bindings: buildBindings() } as never);
  useSessionStore.setState({
    sessions: new Map([['s1', { sessionId: 's1', status: 'idle', title: 'S' } as Session]]),
    selectedSessionId: null,
  });
  useUiStore.setState({ activeModal: null, detailPanelMinimized: false });
});
afterEach(() => useSessionStore.setState({ sessions: new Map(), selectedSessionId: null }));

describe('the AGENDA key', () => {
  it('reads the tasks at startup', () => { show('/'); expect(fetchTasks).toHaveBeenCalledTimes(1); });
  it('goes there and back, query included', () => {
    show('/history?q=x');
    press(); expect(at()).toBe('/agenda');
    press(); expect(at()).toBe('/history?q=x');
  });
  it('closes the session panel and opens it again', () => {
    useSessionStore.setState({ selectedSessionId: 's1' });
    show('/');
    press(); expect(at()).toBe('/agenda'); expect(panel().id).toBeNull();
    press(); expect(at()).toBe('/'); expect(panel()).toEqual({ id: 's1', min: false });
  });
  it('a minimized panel comes back minimized', () => {
    useSessionStore.setState({ selectedSessionId: 's1' });
    useUiStore.setState({ detailPanelMinimized: true });
    show('/'); press(); press();
    expect(panel()).toEqual({ id: 's1', min: true });
  });
  it('a session killed meanwhile: LIVE, with no panel', () => {
    useSessionStore.setState({ selectedSessionId: 's1' });
    show('/queue'); press();
    useSessionStore.setState({ sessions: new Map() });
    press(); expect(at()).toBe('/'); expect(panel().id).toBeNull();
  });
  it('started on AGENDA: LIVE', () => { show('/agenda'); press(); expect(at()).toBe('/'); });
  it('a panel over AGENDA: shows AGENDA first', () => {
    useSessionStore.setState({ selectedSessionId: 's1' });
    show('/agenda'); press();
    expect(at()).toBe('/agenda'); expect(panel().id).toBeNull();
  });
  it('leaving by a tab forgets the way back', () => {
    show('/history'); press();
    fireEvent.click(screen.getByText('queue')); fireEvent.click(screen.getByText('agenda'));
    press(); expect(at()).toBe('/');
  });
  it.each(['field', 'term'])('works from a %s', (label) => {
    show('/history'); press(screen.getByLabelText(label)); expect(at()).toBe('/agenda');
  });
  it('not behind a dialog', () => {
    useUiStore.setState({ activeModal: 'x' });
    show('/history'); press(); expect(at()).toBe('/history');
  });
});
