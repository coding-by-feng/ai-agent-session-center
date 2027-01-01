// callScreen.ts — the voice call screen (Nov 15 2026): who you are talking to, the call's state and clock, the live
// transcript, Mute and End call. Since Nov 22 2026 also the Voice central's panel (its state, current step, time on
// this question, the sessions it handed work to) above the transcript, one line of it in the compact bar, and its
// own replies in the transcript as "Central" lines. The remote audio plays from an element outside this screen, so redrawing it every
// second does not interrupt the sound. With several calls (Dec 24 2026) the page opens with their list, the live one
// first; everything under it is about the current one. Each button has an id, so a redraw keeps focus on it (app.ts render).
import type { SavedMac } from '../savedMacs.js';
import { renderMiniMarkdown } from './miniMarkdown.js';
import { formatDuration, LINE_DOWN_NOTICE, type CentralState, type TaskState } from '../voiceCall.js';
import type { AddedItem } from '../callAdd.js';
import type { CallRow } from '../openCalls.js';
import { heldRows, type SaidRow } from '../saidRows.js';
import { h, icon } from './dom.js';
import { actions, alert, button, para, screen, status } from './parts.js';
import type { Screen, ScreenContext } from './screen.js';

type CallScreen = Extract<Screen, { name: 'call' }>;

const WHO: Record<CallScreen['lines'][number]['role'], string> = { you: 'You', aasc: 'AASC', central: 'Central' };

const CENTRAL_WORDS: Record<CentralState, string> = { working: 'Working', needs_you: 'Needs you', idle: 'Idle', offline: 'Offline' };

const TASK_WORDS: Record<TaskState, string> = {
  working: 'Working', needs_you: 'Needs you', stalled: 'Stalled', finished: 'Finished', failed: 'Failed', cancelled: 'Cancelled',
};

/** ✎ on your own lines while the call is live (Dec 8 2026): opens Fix misheard words (callAddSheet.ts). */
function fixButton(text: string, i: number, fix: ((text: string) => void) | undefined): HTMLElement | null {
  if (!fix || !text.trim()) return null;
  return h('button', {
    class: 'btn btn-quiet call-fix',
    attrs: { type: 'button', id: `call-fix-${i}`, 'aria-label': 'Fix misheard words', title: 'Fix misheard words' },
    on: { click: () => fix(text.trim()) },
  }, icon('pencil'));
}

function transcript(s: CallScreen, fix?: (text: string) => void): HTMLElement | null {
  if (s.lines.length === 0) return null;
  return h('ol', { class: 'call-transcript', attrs: { 'aria-label': 'Transcript', 'aria-live': 'polite' } },
    ...s.lines.map((l, i) => h('li', { class: `call-line call-${l.role}` },
      h('span', { class: 'call-who' }, l.role === 'central' && s.session ? s.session.title : WHO[l.role],
        l.role === 'you' ? fixButton(l.text, i, fix) : null),
      h('span', { class: 'call-text' }, l.text.trim()),
      // The Voice central's table, code or list for this reply: shown, never spoken (miniMarkdown.ts).
      l.role === 'central' && l.screen ? renderMiniMarkdown(l.screen) : null)));
}

const ADDED_WORDS: Record<AddedItem['kind'], string> = { photo: 'Photo', video: 'Video', file: 'File', skill: 'Use' };

/**
 * What ＋ Add put on the Mac for the next question (Nov 24 2026), each with ✕ to take it back, and a file still
 * being sent. Under the transcript, beside the controls that added it.
 */
function addedPanel(s: CallScreen, a: ScreenContext['actions']): HTMLElement | null {
  if (s.pending.length === 0 && s.adding === 0 && !s.addNotice) return null;
  return h('section', { class: 'call-added', attrs: { 'aria-label': 'Goes with the next thing you say' } },
    s.pending.length > 0 || s.adding > 0 ? h('p', { class: 'call-added-head' }, 'Goes with the next thing you say') : null,
    s.pending.length > 0 || s.adding > 0
      ? h('ul', { class: 'call-added-list' },
        ...s.pending.map((item) => h('li', { class: 'call-added-item', attrs: { 'data-kind': item.kind } },
          h('span', { class: 'call-added-kind' }, ADDED_WORDS[item.kind]),
          ' ',
          h('span', { class: 'call-added-name' }, item.name),
          ' ',
          h('button', {
            class: 'btn btn-quiet call-added-remove',
            attrs: { type: 'button', id: `call-remove-${item.id}`, 'aria-label': `Remove ${item.name}`, title: `Remove ${item.name}` },
            on: { click: () => a.removeCallItem(item.id) },
          }, '✕'))),
        s.adding > 0
          ? h('li', { class: 'call-added-item call-added-sending', attrs: { role: 'status' } },
            h('span', { class: 'spinner', attrs: { 'aria-hidden': 'true' } }),
            s.adding === 1 ? 'Sending 1 file to the Mac…' : `Sending ${s.adding} files to the Mac…`)
          : null)
      : null,
    s.addNotice ? h('p', { class: 'alert call-added-notice', attrs: { role: 'alert' } }, s.addNotice) : null);
}

/** "Working · 0:52": the clock only while it is on this call's question. */
function centralStateLine(s: CallScreen): string {
  const c = s.central;
  if (!c) return '';
  const busy = c.since !== null && (c.state === 'working' || c.state === 'needs_you');
  return busy ? `${CENTRAL_WORDS[c.state]} · ${formatDuration(s.now - (c.since ?? s.now))}` : CENTRAL_WORDS[c.state];
}

/** The Voice central's panel. Not a live region: its clock changes every second. */
function centralPanel(s: CallScreen): HTMLElement | null {
  const c = s.central;
  if (!c) return null;
  return h('section', { class: 'call-progress', attrs: { 'aria-label': s.session ? 'Session' : 'Voice central', 'data-state': c.state } },
    h('p', { class: 'call-central-head' },
      h('span', { class: 'call-central-name' }, c.title),
      ' ',
      h('span', { class: 'call-central-state' }, centralStateLine(s))),
    c.step ? h('p', { class: 'call-central-step' }, c.step) : null,
    s.tasks.length > 0 ? h('p', { class: 'call-tasks-head' }, 'Handed off this call') : null,
    s.tasks.length > 0
      ? h('ul', { class: 'call-tasks' },
        ...s.tasks.map((t) => h('li', { class: 'call-task' },
          h('span', { class: 'call-task-title' }, t.title),
          ' ',
          h('span', { class: 'call-task-state', attrs: { 'data-state': t.state } }, TASK_WORDS[t.state]))))
      : null);
}

/**
 * This phone's calls. Tapping a call's name, or Resume, switches to it; Handle opens the session that waits, while the
 * call goes on. Not a live region: the clocks change every second.
 */
function callList(rows: readonly CallRow[], a: ScreenContext['actions']): HTMLElement | null {
  if (rows.length === 0) return null;
  return h('ul', { class: 'call-list', attrs: { 'aria-label': 'Your calls' } },
    ...rows.map((r) => {
      const words = [h('span', { class: 'call-row-title' }, r.title), h('span', { class: 'call-row-state' }, r.text)];
      return h('li', { class: 'call-row', attrs: { 'data-state': r.state, 'aria-current': r.current ? 'true' : null } },
        r.canResume && !r.current
          ? h('button', {
            class: 'call-row-text', attrs: { type: 'button', id: `call-go-${r.key}`, 'aria-label': `${r.title}, ${r.text}. Switch to this call` },
            on: { click: () => a.switchCall(r.key) },
          }, ...words)
          : h('div', { class: 'call-row-text' }, ...words),
        r.canHandle
          ? button('Handle', () => a.handleCall(r.key), 'secondary', { id: `call-handle-${r.key}`, 'aria-label': `Handle what ${r.title} asks` })
          : r.canResume && !r.current
            ? button('Resume', () => a.switchCall(r.key), 'secondary', { id: `call-resume-${r.key}`, 'aria-label': `Resume the call with ${r.title}` })
            : null);
    }));
}

/** The call is live but the phone's microphone gives nothing (Dec 27 2026). */
function micProblem(s: CallScreen, a: ScreenContext['actions']): HTMLElement | null {
  if (!s.micSilent) return null;
  return h('div', { class: 'call-mic' },
    alert('AASC can’t hear you'),
    button('Try microphone again', a.retryMic, 'secondary', { id: 'call-mic-retry' }));
}

/** The Mac's line to Google is down and coming back (Dec 27 2026). */
function lineProblem(s: CallScreen): HTMLElement | null {
  return s.phase === 'live' && s.lineDown && !s.paused ? para(LINE_DOWN_NOTICE, 'hint') : null;
}

/** What the busy session has not got yet, as one line (Dec 27 2026): from a Mac from before the rows. */
function notSentLine(s: CallScreen): HTMLElement | null {
  return s.phase === 'live' && s.unsent ? h('p', { class: 'hint call-unsent', attrs: { role: 'status' } }, `Not sent yet: ${s.unsent}`) : null;
}

function rowButton(text: string, id: string, label: string, onClick: () => void, disabled = false): HTMLElement {
  return h('button', { class: 'btn btn-quiet call-said-btn', attrs: { type: 'button', id, 'aria-label': label, title: label, disabled }, on: { click: onClick } }, text === '✎' ? icon('pencil') : text);
}

function saidRow(r: SaidRow, i: number, held: readonly SaidRow[], a: ScreenContext['actions']): HTMLElement {
  const n = i + 1;
  return h('li', { class: 'call-said-row', attrs: { 'data-sending': r.sending ? 'true' : null } },
    h('p', { class: 'call-said-text' }, h('span', { class: 'call-said-number' }, `${n}`), ' ', r.text),
    r.files.length > 0
      ? h('ul', { class: 'call-said-files', attrs: { 'aria-label': 'Files with these words' } },
        ...r.files.map((f) => h('li', {}, h('span', { class: 'call-added-kind' }, ADDED_WORDS[f.kind]), ' ', f.name)))
      : null,
    r.sending
      ? h('p', { class: 'call-said-going' }, 'Sending…')
      : h('div', { class: 'call-said-actions' },
        ...(held.length > 1
          ? [
              rowButton('▲', `call-row-up-${r.id}`, `Move row ${n} up`, () => a.moveCallRow(r.id, -1), held[0] === r),
              rowButton('▼', `call-row-down-${r.id}`, `Move row ${n} down`, () => a.moveCallRow(r.id, 1), held.at(-1) === r),
            ]
          : []),
        rowButton('✎', `call-row-edit-${r.id}`, `Edit row ${n}`, () => a.editCallRow(r.id)),
        rowButton('✕', `call-row-delete-${r.id}`, `Delete row ${n}`, () => a.removeCallRow(r.id))));
}

/**
 * What was said while the session was busy (Jan 2 2027): a row for each thing said, to edit, move or delete, then all
 * of them to the session's Queue panel or to the session. Saying "queue it" or "send it" does the same.
 */
function notSent(s: CallScreen, a: ScreenContext['actions']): HTMLElement | null {
  const rows = s.rows ?? [];
  if (s.phase !== 'live' || (rows.length === 0 && !s.rowsNotice)) return notSentLine(s);
  const held = heldRows(rows);
  const busy = Boolean(s.rowsSending);
  return h('section', { class: 'call-said', attrs: { 'aria-label': 'Not sent yet' } },
    h('p', { class: 'call-added-head' }, `Not sent yet · ${rows.length}`),
    h('ol', { class: 'call-said-list' }, ...rows.map((r, i) => saidRow(r, i, held, a))),
    s.rowsNotice ? h('p', { class: 'alert call-added-notice', attrs: { role: 'alert' } }, s.rowsNotice) : null,
    held.length > 0
      ? h('div', { class: 'call-said-send' },
        button(s.rowsSending === 'queue' ? 'Queuing…' : 'Queue all', () => a.sendCallRows('queue'), 'primary', { id: 'call-rows-queue', disabled: busy }),
        button(s.rowsSending === 'session' ? 'Sending…' : 'Send now', () => a.sendCallRows('session'), 'secondary', { id: 'call-rows-send', disabled: busy }))
      : null);
}

/** End call, then Pause, Mute and ＋ Add on one row, then Minimize. */
function callButtons(s: CallScreen, a: ScreenContext['actions']): HTMLElement {
  const live = s.phase === 'live';
  return actions(
    button('End call', a.endCall, 'danger', { id: 'call-end' }),
    live
      ? h('div', { class: 'call-row-actions' },
        button(s.paused ? 'Resume' : 'Pause', a.togglePause, 'secondary', { id: 'call-pause', 'aria-pressed': s.paused ? 'true' : 'false' }),
        button(s.muted ? 'Unmute' : 'Mute', a.toggleMute, 'secondary', { id: 'call-mute', 'aria-pressed': s.muted ? 'true' : 'false' }),
        // Nov 24 2026: a photo, video, file, skill or command for the next question; the call memory.
        button('＋ Add', a.openCallAdd, 'secondary', { id: 'call-add', 'aria-haspopup': 'dialog' }))
      : null,
    button('Minimize', a.toggleMinimize, 'quiet', { id: 'call-minimize' }));
}

export function renderCall(s: CallScreen, mac: SavedMac, ctx: ScreenContext): HTMLElement {
  const a = ctx.actions;
  // One call says it all below; the list is for several. A call that is over is not in it, so any row is another call.
  const over = s.phase === 'failed' || s.phase === 'ended';
  const list = callList(over || s.calls.length > 1 ? s.calls : [], a);
  if (over) {
    return screen(s.phase === 'failed' ? 'Call didn’t work' : 'Call ended', null,
      list,
      alert(s.phase === 'failed' ? s.message : null),
      s.phase === 'ended' && s.message ? para(s.message) : null,
      transcript(s),
      actions(
        button('Call again', a.retryCall, 'primary', { id: 'call-retry' }),
        button(list ? 'Back to your calls' : `Back to ${mac.name}`, a.endCall, 'secondary', { id: 'call-back' })));
  }

  // A call to one session (Dec 2 2026) is named after it; a call to the Voice central is "AASC".
  const callee = s.session?.title ?? 'AASC';
  const calling = `Calling ${callee} on ${mac.name}…`;
  const state = s.paused ? 'Paused' : s.lineDown ? 'Reconnecting' : s.muted ? 'Muted' : 'Live';
  const clock = `${state} · ${formatDuration(s.now - (s.startedAt ?? s.now))}`;
  const live = s.phase === 'live';

  if (s.minimized) {
    // The compact bar: the clock and the three controls. Not a live region, like the clock line below.
    return h('main', { class: 'screen call-mini' },
      h('p', { class: 'status call-clock', attrs: { id: 'screen-title', tabindex: -1 } }, live ? clock : calling),
      lineProblem(s),
      micProblem(s, a),
      s.rows?.length ? para(`Not sent yet · ${s.rows.length}`, 'hint') : notSentLine(s),
      s.central
        ? h('p', { class: 'call-mini-central', attrs: { 'data-state': s.central.state } }, `${s.session ? 'Session' : 'Central'}: ${s.central.step ?? CENTRAL_WORDS[s.central.state]}`)
        : null,
      h('div', { class: 'call-mini-actions' },
        live ? button(s.paused ? 'Resume' : 'Pause', a.togglePause, 'secondary', { id: 'call-pause', 'aria-pressed': s.paused ? 'true' : 'false' }) : null,
        live ? button(s.muted ? 'Unmute' : 'Mute', a.toggleMute, 'secondary', { id: 'call-mute', 'aria-pressed': s.muted ? 'true' : 'false' }) : null,
        button('End call', a.endCall, 'danger', { id: 'call-end' }),
        button('Expand', a.toggleMinimize, 'quiet', { id: 'call-expand' })));
  }

  const line = s.phase === 'starting'
    ? status(calling, true)
    // Not a live region: it changes every second, and a screen reader would read each tick.
    : h('p', { class: 'status call-clock' }, clock);

  return screen(list ? 'Calls' : `Call with ${callee}`, null,
    list,
    // The list already gives the current call's state and time.
    list ? null : line,
    lineProblem(s),
    micProblem(s, a),
    centralPanel(s),
    notSent(s, a),
    s.phase === 'live' && s.lines.length === 0
      ? para(s.session ? 'Talk now. What you ask goes to this session, as if you typed it.' : 'Talk now. Ask about your sessions, or ask AASC to start one.', 'hint')
      : null,
    transcript(s, live ? a.fixCallLine : undefined),
    live ? addedPanel(s, a) : null,
    callButtons(s, a));
}
