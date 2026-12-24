/** What happened to a queued prompt, and what can be done with it (Dec 24 2026): one row for every queue on the Mac. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import QueueItemActions, { type QueueItemActionsProps } from './QueueItemActions';
import type { QueueItem } from '@/stores/queueStore';

const ASKING = 'Claude is asking you something. Answer it first';
const item = (over: Partial<QueueItem> = {}): QueueItem => ({ id: 7, sessionId: 's1', text: 'run the tests', position: 0, createdAt: 1, ...over });
const marked = (state: 'sending' | 'not-taken' | 'photo') => item({ send: { id: 'a', state, at: 1 } });

function show(over: Partial<QueueItemActionsProps> = {}) {
  const on = { onSend: vi.fn(), onEdit: vi.fn(), onMoveTo: vi.fn(), onDelete: vi.fn(), up: vi.fn() };
  const props: QueueItemActionsProps = {
    item: item(), number: 1, status: null, blocked: null, enter: true, layout: 'card', moving: false,
    more: [{ id: 'more', items: [{ kind: 'action', id: 'up', label: 'Move up', onSelect: on.up }] }],
    onSend: on.onSend, onEdit: on.onEdit, onMoveTo: on.onMoveTo, onDelete: on.onDelete,
    ...over,
  };
  render(<QueueItemActions {...props} />);
  return on;
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const said = () => screen.queryByTestId('queue-item-status');

afterEach(cleanup);

describe('QueueItemActions', () => {
  it('is Send, three icons, and Delete set apart; each says which prompt it is for', () => {
    show();
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Send prompt 1', 'Edit prompt 1', 'Move prompt 1 to another session', 'More for prompt 1', 'Delete prompt 1',
    ]);
    expect(button('Send prompt 1')).toHaveTextContent('Send');
    expect(said()).toBeNull();
  });

  it('does what each one says', async () => {
    const on = show();
    const user = userEvent.setup();
    await user.click(button('Send prompt 1'));
    await user.click(button('Edit prompt 1'));
    await user.click(button('Delete prompt 1'));
    const move = button('Move prompt 1 to another session');
    await user.click(move);
    for (const fn of [on.onSend, on.onEdit, on.onDelete]) expect(fn).toHaveBeenCalledTimes(1);
    // The list of sessions hangs off this very button.
    expect(on.onMoveTo).toHaveBeenCalledWith(move);
    expect(move).toHaveAttribute('data-queue-move-trigger', '7');
  });

  it('keeps the rest in More, by name', async () => {
    const on = show();
    const user = userEvent.setup();
    await user.click(button('More for prompt 1'));
    await user.click(screen.getByRole('menuitem', { name: 'Move up' }));
    expect(on.up).toHaveBeenCalledTimes(1);
  });

  it('a phone opens its own sheet from More', async () => {
    const onMore = vi.fn();
    show({ layout: 'touch', onMore });
    await userEvent.setup().click(button('More for prompt 1'));
    expect(onMore).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('while it is being sent: says so, sends nothing twice, and can only be deleted', async () => {
    const on = show({ item: marked('sending'), status: { tone: 'plain', text: 'Sending… waiting for Claude to take it' } });
    const send = button('Sending… prompt 1');
    expect(send).toHaveAttribute('aria-disabled', 'true');
    expect(send).toHaveAttribute('aria-busy', 'true');
    await userEvent.setup().click(send);
    expect(on.onSend).not.toHaveBeenCalled();
    expect(button('Edit prompt 1')).toBeDisabled();
    expect(button('Move prompt 1 to another session')).toBeDisabled();
    expect(button('Delete prompt 1')).toBeEnabled();
    expect(said()).toHaveTextContent('Sending… waiting for Claude to take it');
  });

  it('a prompt that needs the person leads with the filled button', () => {
    show({ item: marked('not-taken'), status: { tone: 'warning', text: 'Typed, but Claude hasn’t taken it' } });
    expect(button('Send again prompt 1')).toHaveAttribute('data-filled');
    expect(said()).toHaveAttribute('data-tone', 'warning');
    cleanup();
    show({ item: marked('photo'), status: { tone: 'error', text: 'A photo didn’t upload, so nothing was sent' } });
    expect(button('Try again prompt 1')).toHaveAttribute('data-filled');
    cleanup();
    show();
    expect(button('Send prompt 1')).not.toHaveAttribute('data-filled');
  });

  it('is off while the agent asks something, and a press still says why', async () => {
    const on = show({ blocked: ASKING, status: { tone: 'warning', text: ASKING } });
    const send = button('Send prompt 1');
    expect(send).toHaveAttribute('aria-disabled', 'true');
    expect(send).toHaveAttribute('title', ASKING);
    expect(send).not.toHaveAttribute('aria-busy');
    // Not `disabled`: on a touch screen there is no other way to learn the reason.
    await userEvent.setup().click(send);
    expect(on.onSend).toHaveBeenCalledTimes(1);
  });

  it('reads out what changes', () => {
    show({ status: { tone: 'warning', text: 'Typed, but Claude hasn’t taken it' } });
    expect(said()?.closest('[aria-live="polite"]')).not.toBeNull();
  });
});

/** Layout is in CSS, where no type check reaches it. */
describe('QueueItemActions.module.css', () => {
  const css = readFileSync(resolve(__dirname, '../../styles/modules/QueueItemActions.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
  };

  it('only a List row under a mouse hides its buttons until it is pointed at or holds the focus', () => {
    expect(css.match(/display: none/g)).toHaveLength(1);
    expect(css).toMatch(/@media \(hover: hover\) \{\s*\.foot\[data-layout='line'\]:not\(\[data-noted\]\) \{\s*display: none;/);
    expect(css).toMatch(/\[data-queue-item\]:is\(:hover, :focus-within\) \.foot\[data-layout='line'\]/);
  });

  it('every target is 44px under a finger', () => {
    expect(rule(".foot[data-layout='touch']")).toMatch(/--queue-target: 44px/);
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.foot,\s*\.foot\[data-layout='line'\] \{\s*--queue-target: 44px/);
  });
});
