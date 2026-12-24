/**
 * The prompt queue on a phone (AASC-18).
 *
 * `useIsMobile()` is pinned per test. What is pinned here is the phone's
 * contract, not its pixels: the QUEUE tab never folds, every row carries its
 * controls (no hover reveal), Delete asks first, Move is a sheet, a press and hold
 * reorders — with real touch pointer moves — and a quick swipe does not.
 * The pixels are checked in the phone harness (scratch/phone-harness).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import QueueTab from './QueueTab';
import { HOLD_MS } from '@/hooks/useQueueDragReorder';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import type { Session } from '@/types';
import { createFakeMac } from '@/hooks/fakeMac.fixtures';

const platform = vi.hoisted(() => ({ isMobile: true }));
vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform')>()),
  useIsMobile: () => platform.isMobile,
}));

// The editor and the history sheet have their own suites.
vi.mock('./QueueItemEditModal', () => ({ default: () => null }));
vi.mock('./QueueHistorySheet', () => ({ default: () => null }));
vi.mock('./LoopExcludeWindowsModal', () => ({ default: () => null }));

const item = (id: number, text: string, position: number): QueueItem => ({
  id, sessionId: 's1', text, position, createdAt: position,
});

function seed(texts: string[]) {
  useQueueStore.setState({
    queues: new Map([['s1', texts.map((t, i) => item(i + 1, t, i))]]),
    automation: new Map(),
    composeDrafts: new Map(),
  });
}

const order = () => (useQueueStore.getState().queues.get('s1') ?? []).map((i) => i.text);
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-queue-item]'));
const renderTab = (sessionId = 's1') => render(<QueueTab sessionId={sessionId} sessionStatus="waiting" terminalId="term-1" fullHeight />);

/** A session of its own with Auto-Enter off, on a pretend Mac: the queue store remembers what a session's Mac held. */
function macHolding(sessionId: string, text: string) {
  const mac = createFakeMac();
  vi.stubGlobal('fetch', mac.fetch);
  mac.change(sessionId, [{ ...item(1, text, 0), sessionId }]);
  useQueueStore.getState().setAutoEnter(sessionId, false);
  return mac;
}
afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  platform.isMobile = true;
  useUiStore.setState({ queuePanelCollapsed: true });
  useSessionStore.setState({
    sessions: new Map([
      ['s1', { sessionId: 's1', title: 'AASC', projectName: 'agent-manager', status: 'waiting' } as unknown as Session],
      ['s2', { sessionId: 's2', title: 'Exmouth 3D', projectName: 'exmouth', status: 'idle' } as unknown as Session],
    ]),
    selectedSessionId: 's1',
  });
  seed(['first', 'second', 'third']);
});

describe('QueueTab on a phone — the QUEUE tab is the queue', () => {
  it('is never folded, whatever the docked strip\'s stored flag says, and its header is a label', () => {
    renderTab();
    const root = document.querySelector('[data-queue-panel]') as HTMLElement;
    expect(root.className).not.toMatch(/collapsed/);
    expect(root.className).toMatch(/queuePanelPhone/);
    expect(screen.queryByRole('button', { name: /^▶?\s*QUEUE/ })).toBeNull();
    for (const name of [/Collapse the queue/, /Expand the queue/, /Detach Queue/, /Switch to (card|list) view/]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.getByPlaceholderText(/Add a prompt to the queue/)).toBeInTheDocument();
  });

  it('Auto-Enter is always on in the app, so only Auto-send is a switch (Oct 27 2026)', async () => {
    renderTab();
    expect(screen.queryByRole('button', { name: /Auto-Enter/ })).toBeNull();
    const autoSend = screen.getByRole('button', { name: /Auto-send/ });
    expect(autoSend).toHaveAttribute('aria-pressed', 'true');
    expect(autoSend).toHaveTextContent(/Auto-send\s*on/i);
    await userEvent.setup().click(autoSend);
    expect(useQueueStore.getState().automation.get('s1')?.autoSend).toBe(false);
    expect(screen.getByRole('button', { name: /Auto-send/ })).toHaveTextContent(/off/i);
  });

  it("Send on a phone presses Enter even when the session's Auto-Enter was turned off on the Mac", async () => {
    const mac = macHolding('ph-send', 'first');
    renderTab('ph-send');
    await userEvent.setup().click(within(rows()[0]).getByRole('button', { name: 'Send prompt 1' }));
    await waitFor(() => expect(mac.asked).toMatchObject([{ sessionId: 'ph-send', text: 'first', enter: true }]));
    // The shared flag is the Mac's to change: the phone never flips it.
    expect(useQueueStore.getState().automation.get('ph-send')?.autoEnter).toBe(false);
  });

  it('every row shows its buttons without hover: Send, Edit, Move, More and Delete; the rest is in the More sheet', () => {
    renderTab();
    const names = within(rows()[0]).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names.slice(-5)).toEqual(['Send prompt 1', 'Edit prompt 1', 'Move prompt 1 to another session', 'More for prompt 1', 'Delete prompt 1']);
    expect(rows()[0].querySelector('[data-layout="touch"]')).not.toBeNull();
  });
});

describe('QueueTab on a phone — Delete asks first', () => {
  it('Cancel keeps the prompt; Delete removes it', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(within(rows()[1]).getByRole('button', { name: /Delete prompt 2/ }));
    const sheet = screen.getByRole('dialog', { name: 'Delete prompt 2?' });
    expect(within(sheet).getByText('second')).toBeInTheDocument();
    expect(order()).toEqual(['first', 'second', 'third']);

    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(order()).toEqual(['first', 'second', 'third']);

    await user.click(within(rows()[1]).getByRole('button', { name: /Delete prompt 2/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(order()).toEqual(['first', 'third']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('QueueTab on a phone — More and Move are sheets', () => {
  it('More moves a prompt up, and to the top, staying open on it', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(within(rows()[2]).getByRole('button', { name: /More for prompt 3/ }));
    const sheet = screen.getByRole('dialog', { name: 'Prompt 3' });
    await user.click(within(sheet).getByRole('button', { name: /Move up/ }));
    expect(order()).toEqual(['first', 'third', 'second']);
    // The sheet follows the prompt to its new place.
    expect(screen.getByRole('dialog', { name: 'Prompt 2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Move to top/ }));
    expect(order()).toEqual(['third', 'first', 'second']);
    expect(screen.getByRole('button', { name: /Move up/ })).toBeDisabled();
  });

  it('Move lists the other sessions in a sheet; picking one moves the prompt there', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(within(rows()[0]).getByRole('button', { name: 'Move prompt 1 to another session' }));
    const sheet = await screen.findByRole('dialog', { name: 'Move to another session' });
    expect(within(sheet).queryByText('agent-manager')).toBeNull(); // not its own session
    // The session's name leads; its folder is the second line.
    const target = within(sheet).getByRole('button', { name: /Exmouth 3D/ });
    expect([...target.children].map((c) => c.textContent)).toEqual(['Exmouth 3D', 'exmouth']);
    await user.click(target);
    expect(order()).toEqual(['second', 'third']);
    expect(useQueueStore.getState().queues.get('s2')?.map((i) => i.text)).toEqual(['first']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

/**
 * The gesture inside the real QueueTab, with the rows given real boxes (jsdom has
 * no layout): 80px rows, 8px apart. Pointer events carry pointerType 'touch' and
 * the finger's touchmove is dispatched on the row, as a browser does.
 */
describe('QueueTab on a phone — press and hold to reorder', () => {
  let rectSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const i = rows().indexOf(this);
      const top = i < 0 ? 0 : i * 88;
      return { left: 0, right: 340, top, bottom: top + 80, width: 340, height: i < 0 ? 0 : 80, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => {
    rectSpy.mockRestore();
    vi.useRealTimers();
  });

  const textOf = (row: HTMLElement) => row.querySelector('[data-expanded]') as HTMLElement;
  const down = (el: Element, y: number) =>
    fireEvent.pointerDown(el, { clientX: 200, clientY: y, button: 0, pointerType: 'touch' });
  const finger = (el: Element, y: number) => {
    const tm = new Event('touchmove', { bubbles: true, cancelable: true });
    fireEvent(el, tm);
    fireEvent(window, new (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent(
      'pointermove', { clientX: 200, clientY: y, bubbles: true, cancelable: true },
    ));
    return tm;
  };
  const up = () => fireEvent(window, new Event('pointerup', { bubbles: true }));

  it('a hold on the third prompt, dragged to the top, makes it the first', () => {
    renderTab();
    const third = rows()[2];
    down(textOf(third), 200);
    act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
    expect(rows()[2].className).toMatch(/dragging/);
    const moves: Event[] = [];
    act(() => { for (let y = 190; y >= 10; y -= 20) moves.push(finger(third, y)); });
    expect(moves.every((m) => m.defaultPrevented)).toBe(true); // the list does not scroll away
    act(() => { up(); });
    expect(order()).toEqual(['third', 'first', 'second']);
  });

  it('the held prompt follows the finger and the one it passes slides up; no caret line (Oct 21 2026)', () => {
    renderTab();
    const first = rows()[0];
    down(textOf(first), 40);
    act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
    act(() => { finger(first, 140); }); // 100 px down: its bottom (180) is past the second's middle (128)
    expect(rows()[0].style.getPropertyValue('--queue-drag-dy')).toBe('100px');
    expect(rows()[1].style.getPropertyValue('--queue-shift')).toBe('-88px');
    expect(rows()[2].style.getPropertyValue('--queue-shift')).toBe('');
    expect(rows().some((r) => /dropBefore|dropAfter/.test(r.className))).toBe(false);
    act(() => { up(); });
    expect(order()).toEqual(['second', 'first', 'third']);
    expect(rows().every((r) => !r.style.getPropertyValue('--queue-shift') && !r.style.getPropertyValue('--queue-drag-dy'))).toBe(true);
  });

  it('a quick swipe that starts on a prompt scrolls: nothing is cancelled, nothing moves', () => {
    renderTab();
    const third = rows()[2];
    down(textOf(third), 200);
    const moves: Event[] = [];
    act(() => { for (let i = 1; i <= 6; i++) moves.push(finger(third, 200 - i * 15)); });
    act(() => { vi.advanceTimersByTime(HOLD_MS * 2); });
    act(() => { up(); });
    expect(moves.some((m) => m.defaultPrevented)).toBe(false);
    expect(rows()[2].className).not.toMatch(/dragging/);
    expect(order()).toEqual(['first', 'second', 'third']);
  });

  it('a press on a row\'s button is a tap, never a drag', () => {
    renderTab();
    down(within(rows()[0]).getByRole('button', { name: 'Edit prompt 1' }), 40);
    act(() => { vi.advanceTimersByTime(HOLD_MS * 2); });
    expect(rows()[0].className).not.toMatch(/dragging/);
  });
});

describe('QueueTab on a desktop', () => {
  beforeEach(() => {
    platform.isMobile = false;
    useUiStore.setState({ queuePanelCollapsed: false });
  });

  it('has the Auto-Enter toggle, and its button follows it: Insert types, the person presses Enter', async () => {
    const mac = macHolding('dt-send', 'first');
    renderTab('dt-send');
    expect(screen.getByRole('button', { name: /Auto-Enter OFF/ })).toBeInTheDocument();
    await userEvent.setup().click(within(rows()[0]).getByRole('button', { name: 'Insert prompt 1' }));
    await waitFor(() => expect(mac.asked).toMatchObject([{ text: 'first', enter: false }]));
  });

  it('More is a menu: move up, move down, save to history', async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(within(rows()[1]).getByRole('button', { name: 'More for prompt 2' }));
    const menu = screen.getByRole('menu', { name: 'More for prompt 2' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Move up', 'Move down', 'Save to history']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Move up' }));
    expect(order()).toEqual(['second', 'first', 'third']);
    // The first can't go further up.
    await user.click(within(rows()[0]).getByRole('button', { name: 'More for prompt 1' }));
    expect(screen.getByRole('menuitem', { name: 'Move up' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('Delete removes at once; the strip has its collapse button', async () => {
    renderTab();
    expect(screen.getByRole('button', { name: 'Collapse the queue' })).toBeInTheDocument();
    await userEvent.setup().click(within(rows()[0]).getByRole('button', { name: 'Delete prompt 1' }));
    expect(order()).toEqual(['second', 'third']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

/** The touch-action split lives in CSS, where no type check reaches it. */
describe('Terminal.module.css — the phone rows hand a swipe to the browser', () => {
  const css = readFileSync(resolve(__dirname, '../../styles/modules/Terminal.module.css'), 'utf8');
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
  };
  it('phone rows are pan-y; desktop rows stay none', () => {
    expect(rule('.queuePanelPhone .queueItem')).toMatch(/touch-action:\s*pan-y/);
    expect(rule('.queueItem,\n.queueCard')).toMatch(/touch-action:\s*none/);
  });
  // Oct 21 2026: a tap leaves :hover on a touch screen, so a just-paused row brightened back
  // (0.85) and its power button turned green — it looked enabled. Those looks are pointer-only.
  it('a paused row stays dim on touch: its hover lift and the green power ring need a real pointer', () => {
    const pointerOnly = css.slice(css.indexOf('@media (hover: hover) {\n  .queueItemDisabled:hover'));
    expect(pointerOnly).toMatch(/^@media \(hover: hover\) \{\n {2}\.queueItemDisabled:hover \{/);
    expect(css).not.toMatch(/^\.queueItemDisabled:hover \{/m);
    expect(css).not.toMatch(/^\.queueToggleBtnOff:hover \{/m);
    expect(rule('.queueItemDisabled')).toMatch(/opacity:\s*0\.4;/);
    expect(css).toMatch(/\.queueItemDisabled \.queueItemThumb img \{[^}]*filter:\s*grayscale\(1\)/);
  });

  // Oct 21 2026: blurring the empty box shrank it 88 → 44 px at once, so a tap on a button under it
  // missed. The shrink waits out the tap (also with reduced motion); growing on focus does not wait.
  it('the compose box keeps its size while a tap that blurred it lands', () => {
    expect(rule('.queuePanelPhone .queueTextarea')).toMatch(/transition:\s*min-height 150ms ease 350ms;/);
    expect(css).toMatch(/\.queuePanelPhone \.queueTextarea:focus,\s*\n\.queuePanelPhone \.queueTextarea:not\(:placeholder-shown\) \{\s*\n\s*min-height: 88px;\s*\n\s*transition-delay: 0s;/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\n\s*\.queuePanelPhone \.queueTextarea \{ transition-duration: 0s; \}/);
  });
});
