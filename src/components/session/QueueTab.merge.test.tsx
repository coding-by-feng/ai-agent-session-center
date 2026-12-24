/**
 * QUEUE Select → Merge (Dec 14 2026): choose prompts, review one merged draft, and it
 * replaces them. The draft rules are queueMergeDraft.test.ts's; the swap is
 * queueStore.merge.test.ts's. This proves the panel is wired to both.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import QueueTab from './QueueTab';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';

// The editor is the real one elsewhere; here it shows what it was given and saves it as is.
vi.mock('./QueueItemEditModal', () => ({
  default: (p: { item: QueueItem; title?: string; onSave: (patch: Partial<QueueItem>) => boolean | void; onClose: () => void; onDelete?: () => void }) => (
    <div role="dialog" aria-label={p.title}>
      <pre data-testid="draft">{p.item.text}</pre>
      <span data-testid="has-delete">{p.onDelete ? 'yes' : 'no'}</span>
      <button onClick={() => { if (p.onSave({ type: 'once', text: p.item.text, images: p.item.images }) !== false) p.onClose(); }}>Save draft</button>
    </div>
  ),
}));
vi.mock('./QueueMovePicker', () => ({ default: () => null, MOVE_TRIGGER_ATTR: 'data-move-trigger' }));
vi.mock('./QueueHistorySheet', () => ({ default: () => null }));
vi.mock('./LoopExcludeWindowsModal', () => ({ default: () => null }));

const item = (id: number, text: string, extra: Partial<QueueItem> = {}): QueueItem => ({
  id, sessionId: 's1', text, position: id, createdAt: id, ...extra,
});

describe('QueueTab — Select → Merge', () => {
  beforeEach(() => {
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
    useQueueStore.setState({
      queues: new Map([['s1', [
        item(1, 'suggest gaming patterns /rar'),
        item(2, 'help me finish these'),
        item(3, 'tick every minute', { type: 'loop', intervalMs: 60_000 }),
        item(4, 'optimize the buttons /skill-finder /rar'),
      ]]]),
      automation: new Map(),
      composeDrafts: new Map(),
    });
  });
  afterEach(cleanup);

  const rowOf = (text: string) => screen.getByText(text, { exact: false }).closest('[data-queue-item]') as HTMLElement;

  it('selects prompts, merges them in queue order and replaces them with one', () => {
    render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} floating />);
    fireEvent.click(screen.getByRole('button', { name: 'Select prompts to merge' }));
    const merge = screen.getByRole('button', { name: /^Merge/ });
    expect(merge).toBeDisabled();

    fireEvent.click(rowOf('optimize the buttons'));
    fireEvent.click(rowOf('suggest gaming patterns'));
    expect(rowOf('suggest gaming patterns')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    // Row actions are out of the way while selecting.
    expect(screen.queryByRole('button', { name: 'Move up' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Merge 2/ }));
    const dialog = screen.getByRole('dialog', { name: 'Merge 2 prompts' });
    expect(screen.getByTestId('draft').textContent).toBe('suggest gaming patterns\n\noptimize the buttons\n\n/rar /skill-finder');
    expect(screen.getByTestId('has-delete').textContent).toBe('no');

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(dialog).not.toBeInTheDocument();
    const q = useQueueStore.getState().queues.get('s1')!;
    expect(q.map((i) => [i.id, i.text])).toEqual([
      [1, 'suggest gaming patterns\n\noptimize the buttons\n\n/rar /skill-finder'],
      [2, 'help me finish these'],
      [3, 'tick every minute'],
    ]);
    expect(screen.queryByRole('toolbar', { name: 'Merge selected prompts' })).toBeNull();
  });

  it('keeps the merged draft open when one of its prompts was sent meanwhile', () => {
    render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} floating />);
    fireEvent.click(screen.getByRole('button', { name: 'Select prompts to merge' }));
    fireEvent.click(rowOf('help me finish these'));
    fireEvent.click(rowOf('suggest gaming patterns'));
    fireEvent.click(screen.getByRole('button', { name: /Merge 2/ }));
    act(() => useQueueStore.getState().remove('s1', 1));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(screen.getByRole('dialog', { name: 'Merge 2 prompts' })).toBeInTheDocument();
    expect(useQueueStore.getState().queues.get('s1')!.map((i) => i.id)).toEqual([2, 3, 4]);
  });

  it('does not select a Loop prompt and says why', () => {
    render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} floating />);
    fireEvent.click(screen.getByRole('button', { name: 'Select prompts to merge' }));
    const loop = rowOf('tick every minute');
    expect(loop).toHaveAttribute('aria-disabled', 'true');
    expect(loop).toHaveAttribute('title', 'Loop prompts can’t be merged');
    fireEvent.click(loop);
    expect(loop).toHaveAttribute('aria-checked', 'false');
  });

  it('Escape and Cancel leave selecting without changing the queue', () => {
    render(<QueueTab sessionId="s1" sessionStatus="idle" terminalId={null} floating />);
    const before = useQueueStore.getState().queues.get('s1');
    fireEvent.click(screen.getByRole('button', { name: 'Select prompts to merge' }));
    fireEvent.click(rowOf('help me finish these'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('toolbar', { name: 'Merge selected prompts' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select prompts to merge' }));
    expect(screen.getByText('Choose the prompts to merge')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('toolbar', { name: 'Merge selected prompts' })).toBeNull();
    expect(useQueueStore.getState().queues.get('s1')).toBe(before);
  });
});
