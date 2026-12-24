/**
 * A queued prompt that is on its way while a person has it in hand (Dec 24 2026): its edit form keeps what was typed, it
 * isn't moved away, and the keyboard keeps its place. The form's own rules: QueueItemEditor.test.tsx.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const edition = vi.hoisted(() => ({ liteClient: false }));
vi.mock('@/lib/liteClient', () => ({ get IS_LITE_CLIENT() { return edition.liteClient; } }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('./QueueMovePicker', () => ({
  default: ({ onSelect }: { onSelect: (id: string) => void }) => <button onClick={() => onSelect('q2')}>Move there</button>,
  MOVE_TRIGGER_ATTR: 'data-move-trigger',
}));

import { showToast } from '@/components/ui/ToastContainer';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import QueueTab from './QueueTab';

const item = (id: number, over: Partial<QueueItem> = {}): QueueItem => ({ id, sessionId: 'q1', text: `prompt ${id}`, position: id - 1, createdAt: id, ...over });
const words = (id = 'q1') => (useQueueStore.getState().queues.get(id) ?? []).map((i) => i.text);
const said = () => vi.mocked(showToast).mock.calls.map(([w]) => w);
const LEFT = 'This prompt has left the queue. Save adds your version as a new one';
const panel = (sessionId = 'q1') => <QueueTab sessionId={sessionId} sessionStatus="working" terminalId="t1" floating />;
const send = { id: 'a', state: 'sending' as const, at: 1 };

beforeEach(() => {
  edition.liteClient = false;
  vi.mocked(showToast).mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
  useQueueStore.setState({ queues: new Map([['q1', [item(1), item(2)]]]), automation: new Map(), composeDrafts: new Map() });
});
afterEach(() => vi.unstubAllGlobals());

describe('the edit form', () => {
  const box = () => screen.getByRole('textbox', { name: 'Main prompt' });

  it('outlives its prompt, and saves what was typed as a new one', () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Edit prompt 1' }));
    fireEvent.change(box(), { target: { value: 'better words' } });
    act(() => useQueueStore.getState().remove('q1', 1));
    expect(box()).toHaveValue('better words');
    expect(screen.getByText(LEFT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(words()).toEqual(['prompt 2', 'better words']);
    expect(screen.queryByRole('dialog', { name: 'Edit queue item' })).toBeNull();
  });

  it('follows its session to a new id, and closes when another session is shown', () => {
    const { rerender } = render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Edit prompt 1' }));
    fireEvent.change(box(), { target: { value: 'better words' } });
    act(() => useQueueStore.getState().migrateSession('q1', 'q1-cleared'));
    rerender(panel('q1-cleared'));
    expect(box()).toHaveValue('better words');
    rerender(panel('q2'));
    expect(screen.queryByRole('textbox', { name: 'Main prompt' })).toBeNull();
    act(() => useQueueStore.getState().migrateSession('q1-cleared', 'q1'));
  });
});

describe('the Lite Client’s form', () => {
  const box = () => screen.getByRole('textbox', { name: 'Edit prompt' });

  it('keeps its place, the focus and what was typed when its prompt goes', () => {
    edition.liteClient = true;
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Edit prompt 1' }));
    act(() => box().focus());
    fireEvent.change(box(), { target: { value: 'better words' } });
    act(() => useQueueStore.getState().remove('q1', 1));
    expect(box()).toHaveValue('better words');
    expect(box()).toHaveFocus();
    expect(screen.getByText(LEFT)).toBeInTheDocument();
    // The prompts under it keep their numbers.
    expect(screen.getByRole('button', { name: 'Edit prompt 1' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(words()).toEqual(['prompt 2', 'better words']);
    expect(screen.queryByRole('textbox', { name: 'Edit prompt' })).toBeNull();
  });
});

describe('a prompt that is on its way', () => {
  it('isn’t moved to another session, and the person hears it', () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Move prompt 1 to another session' }));
    act(() => useQueueStore.setState({ queues: new Map([['q1', [item(1, { send }), item(2)]]]) }));
    fireEvent.click(screen.getByRole('button', { name: 'Move there' }));
    expect(said()).toEqual(['Not moved: this prompt is being sent']);
    expect(words()).toEqual(['prompt 1', 'prompt 2']);
  });

  it('takes its row with it, and the next one gets the focus', () => {
    const { container } = render(panel());
    act(() => screen.getByRole('button', { name: 'Send prompt 1' }).focus());
    act(() => useQueueStore.getState().remove('q1', 1));
    expect(container.querySelector('[data-queue-item="2"]')).toHaveFocus();
  });
});
