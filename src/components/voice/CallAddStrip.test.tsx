// CallAddStrip.test.tsx — ＋ Add on the CALL tab (Dec 8 2026): the chips, the hint, and the tab taking a paste or a
// drop. The store's addFiles is a spy: no upload, microphone or server.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import CallTranscript from './CallTranscript';
import { useVoiceCallStore, type CallAddedChip } from '@/stores/voiceCallStore';
import { namePasted } from '@/hooks/useCallAddTarget';

const TARGET = { sessionId: 's1', title: 'Content Central' };
const chip = (over: Partial<CallAddedChip>): CallAddedChip => ({
  key: 'k1', name: 'spec.pdf', kind: 'file', state: 'ready', id: 'att1', message: null, preview: null, readyAt: 1, ...over,
});

let addFiles: ReturnType<typeof vi.fn<(files: readonly File[]) => Promise<void>>>;
let removeAdded: ReturnType<typeof vi.fn<(key: string) => void>>;
beforeEach(() => {
  addFiles = vi.fn<(files: readonly File[]) => Promise<void>>(async () => {});
  removeAdded = vi.fn<(key: string) => void>();
  useVoiceCallStore.setState({
    phase: 'live', target: TARGET, callId: 'c1', message: null, muted: false, startedAt: Date.now(), lines: [], sessionState: null,
    transcriptShown: false, added: [], addFiles, removeAdded,
  });
});

describe('CallAddStrip in the CALL tab', () => {
  it('shows the hint and ＋ Add while nothing is added, and nothing at all once the call is over', () => {
    const { unmount } = render(<CallTranscript />);
    expect(screen.getByText(/or drop files here · up to 10, 100 MB each/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '＋ Add' })).toBeTruthy();
    unmount();
    useVoiceCallStore.setState({ phase: 'ended' });
    render(<CallTranscript />);
    expect(screen.queryByRole('button', { name: '＋ Add' })).toBeNull();
  });

  it('lists what goes with the next question, says why one failed, and ✕ removes it', () => {
    useVoiceCallStore.setState({
      added: [chip({}), chip({ key: 'k2', name: 'big.mov', state: 'failed', id: null, message: 'big.mov is over 100 MB.' }), chip({ key: 'k3', name: 'a.png', state: 'uploading', id: null })],
    });
    render(<CallTranscript />);
    const list = screen.getByRole('list', { name: 'Goes with your next question' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByRole('alert').textContent).toBe('big.mov is over 100 MB.');
    expect(screen.getByText('adding…')).toBeTruthy();
    expect(screen.queryByText(/or drop files here/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove big.mov' }));
    expect(removeAdded).toHaveBeenCalledWith('k2');
  });

  it('a picked file goes to the store', () => {
    render(<CallTranscript />);
    const file = new File(['x'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('call-add-input'), { target: { files: [file] } });
    expect(addFiles).toHaveBeenCalledWith([file]);
  });

  it('the tab takes a pasted screenshot, named by the time; a paste into a text field stays text', () => {
    render(<CallTranscript />);
    const tab = screen.getByRole('region', { name: /Call transcript with/ });
    const shot = new File(['png'], 'image.png', { type: 'image/png' });
    fireEvent.paste(tab, { clipboardData: { files: [shot] } });
    const [[sent]] = addFiles.mock.calls;
    expect(sent[0].name).toMatch(/^screenshot-\d\d-\d\d-\d\d\.png$/);

    addFiles.mockClear();
    const field = document.createElement('textarea');
    tab.appendChild(field);
    fireEvent.paste(field, { clipboardData: { files: [shot] } });
    expect(addFiles).not.toHaveBeenCalled();
  });

  it('the tab takes dropped files and marks itself while they hover', () => {
    render(<CallTranscript />);
    const tab = screen.getByRole('region', { name: /Call transcript with/ });
    const file = new File(['x'], 'spec.pdf', { type: 'application/pdf' });
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none' };
    fireEvent.dragEnter(tab, { dataTransfer });
    fireEvent.dragOver(tab, { dataTransfer });
    expect(tab.hasAttribute('data-dragging')).toBe(true);
    // Onto a child and back: a dragleave with no relatedTarget (Safari) must not drop the highlight.
    const child = screen.getByRole('button', { name: '＋ Add' });
    fireEvent.dragEnter(child, { dataTransfer });
    fireEvent.dragLeave(tab, { dataTransfer });
    expect(tab.hasAttribute('data-dragging')).toBe(true);
    fireEvent.drop(tab, { dataTransfer });
    expect(tab.hasAttribute('data-dragging')).toBe(false);
    expect(addFiles).toHaveBeenCalledWith([file]);
  });
});

describe('namePasted', () => {
  it('numbers several pasted images, and leaves a named file alone', () => {
    const at = new Date(2026, 11, 8, 9, 3, 7);
    const out = namePasted([new File(['a'], 'image.png', { type: 'image/png' }), new File(['b'], 'image.png', { type: 'image/png' }), new File(['c'], 'r.pdf')], at);
    expect(out.map((f) => f.name)).toEqual(['screenshot-09-03-07-1.png', 'screenshot-09-03-07-2.png', 'r.pdf']);
  });
});
