// NoteEditor.draft.test.tsx — a note being typed survives a tab change on the phone (Dec 25 2026).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import NoteEditor from './NoteEditor';
import { useNoteDraftStore } from '@/lib/noteDrafts';

const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const editor = (key: string | undefined, onSubmit = vi.fn(async () => true)) =>
  render(<NoteEditor sessionId={key ?? 's1'} draftKey={key} onSubmit={onSubmit} clearOnSubmit />);

beforeEach(() => useNoteDraftStore.setState({ drafts: new Map() }));

describe('NoteEditor draft', () => {
  it('comes back with what was typed, for its own session only', async () => {
    const user = userEvent.setup();
    const first = editor('s1');
    await user.type(box(), 'half a note');
    first.unmount();
    const other = editor('s2');
    expect(box().value).toBe('');
    other.unmount();
    editor('s1');
    expect(box().value).toBe('half a note');
  });

  it('forgets it once saved', async () => {
    const user = userEvent.setup();
    const first = editor('s1');
    await user.type(box(), 'done');
    await user.click(screen.getByRole('button', { name: 'SAVE NOTE' }));
    await waitFor(() => expect(box().value).toBe(''));
    first.unmount();
    editor('s1');
    expect(box().value).toBe('');
  });

  it('forgets it when the save finishes after the tab was left, in an editor opened meanwhile too', async () => {
    const user = userEvent.setup();
    let finish: (ok: boolean) => void = () => {};
    const first = editor('s1', vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; })));
    await user.type(box(), 'slow link');
    await user.click(screen.getByRole('button', { name: 'SAVE NOTE' }));
    first.unmount();
    editor('s1');
    expect(box().value).toBe('slow link');
    await act(async () => finish(true));
    expect(box().value).toBe('');
  });

  it('keeps it when the save fails', async () => {
    const user = userEvent.setup();
    editor('s1', vi.fn(async () => false));
    await user.type(box(), 'again');
    await user.click(screen.getByRole('button', { name: 'SAVE NOTE' }));
    expect(box().value).toBe('again');
  });

  it('follows a session that was re-keyed, and never replaces text already there', () => {
    const { setDraft, moveDraft } = useNoteDraftStore.getState();
    setDraft('old', 'half');
    moveDraft('old', 'new');
    expect([...useNoteDraftStore.getState().drafts]).toEqual([['new', 'half']]);
    setDraft('old', 'other');
    moveDraft('old', 'new');
    expect([...useNoteDraftStore.getState().drafts]).toEqual([['new', 'half']]);
  });

  it('keeps nothing without a key (the desktop)', async () => {
    const user = userEvent.setup();
    const first = editor(undefined);
    await user.type(box(), 'x');
    first.unmount();
    editor(undefined);
    expect(box().value).toBe('');
  });
});
