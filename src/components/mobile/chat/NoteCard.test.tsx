// NoteCard.test.tsx — Claude's "Heads up" note in the Chat (Jan 2 2027): its own answers through the checked route, and
// "Chat in main session" into this device's message box.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TerminalNote } from '@/types';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import NoteCard from './NoteCard';

const NOTE: TerminalNote = {
  id: 'n1',
  label: 'Heads up',
  text: 'Orders can carry an old price, because `cache.py` reuses saved prices.',
  options: [{ key: '1', label: 'Learn more' }, { key: '2', label: 'Knew this already' }, { key: '0', label: 'Dismiss' }],
};
const LEARNED: TerminalNote = {
  ...NOTE,
  id: 'n2',
  more: 'Order prices can be a day old\n- cache.py saves each price.',
  options: [{ key: '1', label: 'Understood' }, { key: '2', label: 'Chat in main session' }, { key: '0', label: 'Dismiss' }],
};

function stub(status = 200, body: unknown = { success: true }) {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    return { ok: status < 300, status, json: async () => body };
  }));
  return calls;
}
const show = (note: TerminalNote) => {
  const handlers = { onTerminal: vi.fn(), onChat: vi.fn() };
  render(<NoteCard sessionId="s1" note={note} {...handlers} />);
  return handlers;
};

beforeEach(() => useComposerDraftStore.setState({ drafts: {} }));
afterEach(() => vi.unstubAllGlobals());

describe('NoteCard', () => {
  it('shows the note with the terminal’s own answers, `0` as the ✕', () => {
    stub();
    show(NOTE);
    expect(screen.getByRole('heading', { name: 'Heads up' })).toBeInTheDocument();
    expect(screen.getByText('cache.py').tagName).toBe('CODE');
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Dismiss', 'Learn more', 'Knew this already']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([['Learn more', '1'], ['Knew this already', '2'], ['Dismiss', '0']])('%s sends its digit for this very note', async (name, key) => {
    const calls = stub();
    show(NOTE);
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(calls).toEqual([{ url: '/api/sessions/s1/terminal-note/answer', body: { id: 'n1', key } }]));
  });

  it('puts the note into this device’s message box for “Chat in main session”, and closes the terminal’s', async () => {
    const calls = stub();
    useComposerDraftStore.setState({ drafts: { s1: 'Before that:' } });
    const { onChat } = show(LEARNED);
    fireEvent.click(screen.getByRole('button', { name: 'Chat in main session' }));
    await waitFor(() => expect(onChat).toHaveBeenCalledTimes(1));
    expect(calls).toEqual([{ url: '/api/sessions/s1/terminal-note/answer', body: { id: 'n2', key: '1' } }]);
    const draft = useComposerDraftStore.getState().drafts.s1;
    expect(draft).toMatch(/^Before that:\nHere is a note offered by a side agent:\n> Heads up · Orders/);
    expect(draft).toContain('> - cache.py saves each price.');
  });

  it('says why nothing was pressed, keeps the box as it was, and leads to the terminal', async () => {
    stub(409, { success: false, code: 'box_in_use' });
    const { onTerminal, onChat } = show(LEARNED);
    fireEvent.click(screen.getByRole('button', { name: 'Chat in main session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('There is text in the terminal’s input box. Send or clear it first.');
    expect(useComposerDraftStore.getState().drafts.s1).toBeUndefined();
    expect(onChat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open terminal' }));
    expect(onTerminal).toHaveBeenCalledTimes(1);
  });
});
