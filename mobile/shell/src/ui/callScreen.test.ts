// @vitest-environment jsdom
// callScreen.test.ts — the call screen's Voice central panel, its compact-bar line and Central lines (Nov 22 2026).
import { describe, it, expect, vi } from 'vitest';
import type { SavedMac } from '../savedMacs.js';
import { renderCall } from './callScreen.js';
import type { CallRow } from '../openCalls.js';
import type { Screen, ScreenContext } from './screen.js';

type CallScreen = Extract<Screen, { name: 'call' }>;

const mac = { id: 'm1', name: 'Mac mini' } as SavedMac;

const ctx = {
  actions: new Proxy({}, { get: () => vi.fn() }),
} as unknown as ScreenContext;

const call = (over: Partial<CallScreen> = {}): CallScreen => ({
  name: 'call', macId: 'm1', back: '/', phase: 'live', message: null, muted: false, paused: false, minimized: false,
  lines: [], central: null, tasks: [], pending: [], adding: 0, addNotice: null, startedAt: 0, now: 68_000, calls: [],
  ...over,
});

const text = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('renderCall: the Voice central', () => {
  it('shows its state, step, time on this question and the sessions it handed work to', () => {
    const el = renderCall(call({
      central: { title: 'Voice', state: 'working', step: 'Checking your sessions', since: 16_000 },
      tasks: [{ title: 'AASC docs', state: 'working' }, { title: 'Image Blaster', state: 'finished' }],
    }), mac, ctx);
    const panel = el.querySelector('.call-progress');
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute('aria-label')).toBe('Voice central');
    expect(text(panel?.querySelector('.call-central-state') ?? null)).toBe('Working · 0:52');
    expect(text(panel?.querySelector('.call-central-step') ?? null)).toBe('Checking your sessions');
    const rows = Array.from(panel?.querySelectorAll('.call-task') ?? []).map(text);
    expect(rows).toEqual(['AASC docs Working', 'Image Blaster Finished']);
    // Above the transcript, so it stays in view while the transcript scrolls.
    const order = Array.from(el.querySelectorAll('.call-progress, .call-transcript')).map((n) => n.className);
    expect(order[0]).toBe('call-progress');
  });

  it('says idle without a step or clock, and names a central that needs the person', () => {
    const idle = renderCall(call({ central: { title: 'Voice', state: 'idle', step: null, since: null } }), mac, ctx);
    expect(text(idle.querySelector('.call-central-state'))).toBe('Idle');
    expect(idle.querySelector('.call-central-step')).toBeNull();
    expect(idle.querySelector('.call-tasks')).toBeNull();
    const needs = renderCall(call({ central: { title: 'Voice', state: 'needs_you', step: 'Waiting for your approval', since: 60_000 } }), mac, ctx);
    expect(text(needs.querySelector('.call-central-state'))).toBe('Needs you · 0:08');
    expect(needs.querySelector('.call-progress')?.getAttribute('data-state')).toBe('needs_you');
  });

  it('has no panel before the first read', () => {
    expect(renderCall(call(), mac, ctx).querySelector('.call-progress')).toBeNull();
  });

  it('labels the central’s own reply "Central" in the transcript', () => {
    const el = renderCall(call({ lines: [{ role: 'aasc', text: 'Let me check.' }, { role: 'central', text: 'v2.10.80 adds dictation.' }] }), mac, ctx);
    const lines = Array.from(el.querySelectorAll('.call-line')).map((l) => [l.className, text(l.querySelector('.call-who'))]);
    expect(lines).toEqual([['call-line call-aasc', 'AASC'], ['call-line call-central', 'Central']]);
  });

  it('the compact bar keeps one line of the central’s state and step', () => {
    const el = renderCall(call({
      minimized: true,
      central: { title: 'Voice', state: 'working', step: 'Checking your sessions', since: 16_000 },
    }), mac, ctx);
    expect(text(el.querySelector('.call-mini-central'))).toBe('Central: Checking your sessions');
    const idle = renderCall(call({ minimized: true, central: { title: 'Voice', state: 'idle', step: null, since: null } }), mac, ctx);
    expect(text(idle.querySelector('.call-mini-central'))).toBe('Central: Idle');
    expect(renderCall(call({ minimized: true }), mac, ctx).querySelector('.call-mini-central')).toBeNull();
  });

  it('an ended call shows no panel', () => {
    const el = renderCall(call({ phase: 'ended', central: { title: 'Voice', state: 'working', step: 'Thinking', since: 1 } }), mac, ctx);
    expect(el.querySelector('.call-progress')).toBeNull();
  });
});

describe('renderCall: a Central line with an on-screen part (Nov 23 2026)', () => {
  it('draws the spoken words, then the table and code under them; other lines stay plain text', () => {
    const el = renderCall(call({
      lines: [
        { role: 'you', text: '**not markdown** | a |' },
        { role: 'central', text: 'It found two changes.', screen: '| Change | Words |\n| --- | --- |\n| Cover | 6 |\n\n```\nnpm run build\n```' },
      ],
    }), mac, ctx);
    const central = el.querySelector('.call-central');
    expect(text(central?.querySelector('.call-text') ?? null)).toBe('It found two changes.');
    expect(central?.querySelector('.call-md table th')?.textContent).toBe('Change');
    expect(central?.querySelector('.call-md pre code')?.textContent).toBe('npm run build');
    expect(el.querySelector('.call-you .call-md')).toBeNull();
    expect(text(el.querySelector('.call-you .call-text'))).toBe('**not markdown** | a |');
  });
});

describe('renderCall: ＋ Add (Nov 24 2026)', () => {
  it('offers ＋ Add on a live call only, between Mute and Minimize', () => {
    const live = renderCall(call(), mac, ctx);
    const ids = Array.from(live.querySelectorAll('.actions button')).map((b) => b.id);
    expect(ids).toEqual(['call-end', 'call-pause', 'call-mute', 'call-add', 'call-minimize']);
    expect(live.querySelector('#call-add')?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(renderCall(call({ phase: 'starting' }), mac, ctx).querySelector('#call-add')).toBeNull();
    expect(renderCall(call({ minimized: true }), mac, ctx).querySelector('#call-add')).toBeNull();
  });

  it('lists what goes with the next question, each with its own ✕, and a file still being sent', () => {
    const removeCallItem = vi.fn();
    const local = { actions: new Proxy({ removeCallItem }, { get: (t, k) => (k in t ? (t as Record<string, unknown>)[k as string] : vi.fn()) }) } as unknown as ScreenContext;
    const el = renderCall(call({ pending: [{ id: 'att1', kind: 'photo', name: 'receipt.jpg' }, { id: 'att2', kind: 'skill', name: '/expense-log' }], adding: 1 }), mac, local);
    const panel = el.querySelector('.call-added');
    expect(panel?.getAttribute('aria-label')).toBe('Goes with the next thing you say');
    expect(Array.from(panel?.querySelectorAll('.call-added-item') ?? []).map(text)).toEqual([
      'Photo receipt.jpg ✕', 'Use /expense-log ✕', 'Sending 1 file to the Mac…',
    ]);
    (el.querySelector('[aria-label="Remove receipt.jpg"]') as HTMLButtonElement).click();
    expect(removeCallItem).toHaveBeenCalledWith('att1');
  });

  it('shows nothing when nothing was added, and says why an add failed', () => {
    expect(renderCall(call(), mac, ctx).querySelector('.call-added')).toBeNull();
    const el = renderCall(call({ addNotice: 'big.mov is over 100 MB.' }), mac, ctx);
    expect(text(el.querySelector('.call-added-notice'))).toBe('big.mov is over 100 MB.');
  });
});

describe('renderCall: a call to one session (Dec 2 2026)', () => {
  const session = { id: 's1', title: 'KTS review' };

  it('is named after the session, and so are its replies and panel', () => {
    const el = renderCall(call({
      session,
      central: { title: 'KTS review', state: 'working', step: null, since: 0 },
      lines: [{ role: 'central', text: 'All tests pass.' }],
    }), mac, ctx);
    expect(text(el.querySelector('h1'))).toBe('Call with KTS review');
    expect(el.querySelector('.call-progress')?.getAttribute('aria-label')).toBe('Session');
    expect(text(el.querySelector('.call-central .call-who'))).toBe('KTS review');
  });

  it('says whom it is calling while it starts, also in the compact bar', () => {
    expect(text(renderCall(call({ session, phase: 'starting' }), mac, ctx))).toContain('Calling KTS review on Mac mini…');
    expect(text(renderCall(call({ session, phase: 'starting', minimized: true }), mac, ctx))).toContain('Calling KTS review on Mac mini…');
  });
});

describe('renderCall: fixing a misheard word (Dec 8 2026)', () => {
  it('puts ✎ on your own lines while live, and it opens the fix for that line', () => {
    const fixCallLine = vi.fn();
    const live = { actions: new Proxy({ fixCallLine }, { get: (t, k) => (k === 'fixCallLine' ? fixCallLine : vi.fn()) }) } as unknown as ScreenContext;
    const el = renderCall(call({ lines: [{ role: 'you', text: ' open agent manger ' }, { role: 'aasc', text: 'Opening it.' }] }), mac, live);
    const fixes = el.querySelectorAll<HTMLButtonElement>('.call-fix');
    expect(fixes).toHaveLength(1);
    expect(fixes[0].getAttribute('aria-label')).toBe('Fix misheard words');
    expect(fixes[0].id).toBe('call-fix-0');
    fixes[0].click();
    expect(fixCallLine).toHaveBeenCalledWith('open agent manger');
  });

  it('has no ✎ once the call ended', () => {
    const el = renderCall(call({ phase: 'ended', lines: [{ role: 'you', text: 'open agent manger' }] }), mac, ctx);
    expect(el.querySelector('.call-fix')).toBeNull();
  });
});

describe('renderCall: several calls (Dec 24 2026)', () => {
  const row = (over: Partial<CallRow>): CallRow => ({ key: 'a', title: 'API tests', state: 'live', text: 'Live · 1:10', current: false, canResume: false, canHandle: false, ...over });
  const rows = [
    row({ current: true }),
    row({ key: 'b', title: 'Build fix', state: 'paused', text: 'Paused 4 min', canResume: true }),
    row({ key: 'c', title: 'Docs pass', state: 'approval', text: 'Needs your OK', canResume: true, canHandle: true }),
  ];
  const spied = () => {
    const switchCall = vi.fn();
    const handleCall = vi.fn();
    const actions = new Proxy({ switchCall, handleCall }, { get: (t, k) => (t as Record<string | symbol, unknown>)[k] ?? vi.fn() });
    return { switchCall, handleCall, ctx: { actions } as unknown as ScreenContext };
  };

  it('lists them with Resume or Handle, and gives the live call no second clock', () => {
    const t = spied();
    const el = renderCall(call({ calls: rows }), mac, t.ctx);
    expect(text(el.querySelector('h1'))).toBe('Calls');
    expect(Array.from(el.querySelectorAll('.call-row')).map((r) => [text(r.querySelector('.call-row-title')), text(r.querySelector('.call-row-state')), text(r.querySelector('.btn'))])).toEqual([
      ['API tests', 'Live · 1:10', ''], ['Build fix', 'Paused 4 min', 'Resume'], ['Docs pass', 'Needs your OK', 'Handle'],
    ]);
    expect(el.querySelector('.call-clock')).toBeNull();
    (el.querySelector('#call-resume-b') as HTMLButtonElement).click();
    (el.querySelector('#call-go-c') as HTMLButtonElement).click();
    (el.querySelector('#call-handle-c') as HTMLButtonElement).click();
    expect(t.switchCall.mock.calls).toEqual([['b'], ['c']]);
    expect(t.handleCall).toHaveBeenCalledWith('c');
  });

  it('shows no list for one call, and lists the others when a call is over', () => {
    expect(renderCall(call({ calls: rows.slice(0, 1) }), mac, ctx).querySelector('.call-list')).toBeNull();
    const ended = renderCall(call({ phase: 'ended', calls: rows.slice(1, 2) }), mac, ctx);
    expect(ended.querySelectorAll('.call-row')).toHaveLength(1);
    expect(text(ended.querySelector('#call-back'))).toBe('Back to your calls');
    expect(text(renderCall(call({ phase: 'ended' }), mac, ctx).querySelector('#call-back'))).toBe('Back to Mac mini');
  });
});

// Dec 27 2026: "Live" must not hide a microphone that gives nothing.
describe('renderCall: a microphone with no sound', () => {
  it('says so with a way to try again, on the page and in the compact bar', () => {
    const retryMic = vi.fn();
    const own = { actions: new Proxy({}, { get: (_t, key) => (key === 'retryMic' ? retryMic : vi.fn()) }) } as unknown as ScreenContext;
    for (const minimized of [false, true]) {
      const el = renderCall(call({ micSilent: true, minimized }), mac, own);
      expect(text(el.querySelector('[role="alert"]'))).toContain('AASC can’t hear you');
      el.querySelector<HTMLButtonElement>('#call-mic-retry')?.click();
    }
    expect(retryMic).toHaveBeenCalledTimes(2);
  });

  it('says nothing while the microphone works', () => {
    expect(renderCall(call(), mac, ctx).querySelector('#call-mic-retry')).toBeNull();
  });
});

describe('renderCall: the "Not sent yet" rows (Jan 2 2027)', () => {
  const rows = [
    { id: 'row1', text: 'Rename follows the call', sending: false, files: [{ id: 'att1', kind: 'photo' as const, name: 'shot.png' }] },
    { id: 'row2', text: 'Make the button blue', sending: false, files: [] },
  ];
  const session = { id: 's1', title: 'KTS' };
  const click = (el: HTMLElement, id: string): void => { (el.querySelector(`#${id}`) as HTMLElement).click(); };

  it('draws one row for each thing said, with its picture, and its buttons do what they say', () => {
    const on = { editCallRow: vi.fn(), moveCallRow: vi.fn(), removeCallRow: vi.fn(), sendCallRows: vi.fn() };
    const el = renderCall(call({ session, rows, unsent: 'Rename follows the call. Make the button blue' }), mac, { actions: { ...on } } as unknown as ScreenContext);
    expect(Array.from(el.querySelectorAll('.call-said-text')).map(text)).toEqual(['1 Rename follows the call', '2 Make the button blue']);
    expect(text(el.querySelector('.call-said-files'))).toBe('Photo shot.png');
    expect(text(el.querySelector('.call-said .call-added-head'))).toBe('Not sent yet · 2');
    expect(el.querySelector('.call-unsent')).toBeNull();
    expect((el.querySelector('#call-row-up-row1') as HTMLButtonElement).disabled).toBe(true);
    expect((el.querySelector('#call-row-down-row2') as HTMLButtonElement).disabled).toBe(true);
    click(el, 'call-row-down-row1');
    click(el, 'call-row-edit-row2');
    click(el, 'call-row-delete-row2');
    click(el, 'call-rows-queue');
    click(el, 'call-rows-send');
    expect(on.moveCallRow).toHaveBeenCalledWith('row1', 1);
    expect(on.editCallRow).toHaveBeenCalledWith('row2');
    expect(on.removeCallRow).toHaveBeenCalledWith('row2');
    expect(on.sendCallRows.mock.calls).toEqual([['queue'], ['session']]);
  });

  it('a row on its way has no buttons; while the Mac takes them neither button can be pressed; a refusal is said', () => {
    const going = renderCall(call({ session, rows: [{ ...rows[0], sending: true }] }), mac, ctx);
    expect(text(going.querySelector('.call-said-going'))).toBe('Sending…');
    expect(going.querySelector('.call-said-btn')).toBeNull();
    expect(going.querySelector('#call-rows-queue')).toBeNull();
    const busy = renderCall(call({ session, rows, rowsSending: 'queue', rowsNotice: 'The queue is full.' }), mac, ctx);
    expect((busy.querySelector('#call-rows-send') as HTMLButtonElement).disabled).toBe(true);
    expect(text(busy.querySelector('#call-rows-queue'))).toBe('Queuing…');
    expect(text(busy.querySelector('[role="alert"]'))).toBe('The queue is full.');
  });

  it('the compact bar says how many; an older Mac still gives its one line; nothing once the call is over', () => {
    expect(text(renderCall(call({ session, rows, minimized: true }), mac, ctx))).toContain('Not sent yet · 2');
    expect(text(renderCall(call({ session, rows: [], unsent: 'old words' }), mac, ctx).querySelector('.call-unsent'))).toBe('Not sent yet: old words');
    expect(text(renderCall(call({ session, rows, phase: 'ended' }), mac, ctx))).not.toContain('Not sent yet');
  });
});
