/** The edit form of a queued prompt keeps what was typed, whatever happens to its prompt meanwhile (Dec 24 2026). */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';
import QueueItemEditor from './QueueItemEditor';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

const item = (over: Partial<QueueItem> = {}): QueueItem => ({ id: 1, sessionId: 'e1', text: 'old words', position: 0, createdAt: 1, ...over });
const words = (id = 'e1') => (useQueueStore.getState().queues.get(id) ?? []).map((i) => i.text);
const box = () => screen.getByRole('textbox', { name: 'Main prompt' });
const LEFT = 'This prompt has left the queue. Save adds your version as a new one';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  useQueueStore.setState({ queues: new Map([['e1', [item(), item({ id: 2, text: 'the next one', position: 1 })]]]), automation: new Map() });
});
afterEach(() => vi.unstubAllGlobals());

describe('QueueItemEditor', () => {
  it('saves over its prompt, and closes', () => {
    const onClose = vi.fn();
    render(<QueueItemEditor sessionId="e1" item={item()} onClose={onClose} />);
    expect(screen.queryByText(LEFT)).toBeNull();
    fireEvent.change(box(), { target: { value: 'new words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(words()).toEqual(['new words', 'the next one']);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the words when the agent takes the prompt, says so, and saves them as a new one', () => {
    const onClose = vi.fn();
    render(<QueueItemEditor sessionId="e1" item={item()} onClose={onClose} />);
    fireEvent.change(box(), { target: { value: 'half a new' } });
    act(() => useQueueStore.getState().remove('e1', 1));
    expect(screen.getByRole('status')).toHaveTextContent(LEFT);
    expect(box()).toHaveValue('half a new');
    expect(screen.queryByRole('button', { name: 'Delete item' })).toBeNull();
    fireEvent.change(box(), { target: { value: 'new words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(words()).toEqual(['the next one', 'new words']);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays open, words and all, while the prompt is being sent', () => {
    const onClose = vi.fn();
    render(<QueueItemEditor sessionId="e1" item={item()} onClose={onClose} />);
    fireEvent.change(box(), { target: { value: 'new words' } });
    act(() => useQueueStore.setState({ queues: new Map([['e1', [item({ send: { id: 'a', state: 'sending', at: 1 } })]]]) }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(box()).toHaveValue('new words');
    expect(words()).toEqual(['old words']);
  });

  it('follows its session to a new id', () => {
    render(<QueueItemEditor sessionId="e1" item={item()} onClose={() => {}} />);
    fireEvent.change(box(), { target: { value: 'new words' } });
    act(() => useQueueStore.getState().migrateSession('e1', 'e1-cleared'));
    expect(screen.queryByText(LEFT)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(words('e1-cleared')).toEqual(['new words', 'the next one']);
    act(() => useQueueStore.getState().migrateSession('e1-cleared', 'e1'));
  });
});
