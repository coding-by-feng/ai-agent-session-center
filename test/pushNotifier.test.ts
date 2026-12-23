// test/pushNotifier.test.ts — AASC-16 (Mac side): which session changes reach a phone, and what they carry.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  decidePush, settleMs, stillApplies, cooldownMs, type PushView,
} from '../server/push/pushRules.js';
import { createPushNotifier, buildPushMessage, type PushMessage } from '../server/push/pushNotifier.js';
import type { Session } from '../src/types/session.js';

const v = (status: string, extra: Partial<PushView> = {}): PushView => ({ status, hasInterruption: false, ...extra });

describe('decidePush', () => {
  it.each([
    [v('working'), v('approval'), 'approval'],
    [v('working'), v('input'), 'input'],
    [v('working'), v('waiting'), 'finished'],
    [v('prompting'), v('waiting'), 'finished'],
    [v('waiting'), v('waiting', { hasInterruption: true }), 'interrupted'],
    [v('working'), v('waiting', { hasInterruption: true }), 'interrupted'],
  ] as const)('%o → %o is %s', (prev, next, kind) => {
    expect(decidePush(prev, next)).toBe(kind);
  });

  it.each([
    [v('approval'), v('approval')],
    [v('waiting'), v('waiting')],
    [v('waiting'), v('idle')],
    [v('ended'), v('waiting')],
    [v('idle'), v('working')],
  ])('%o → %o needs no notification', (prev, next) => {
    expect(decidePush(prev, next)).toBeNull();
  });

  it('never notifies on a first sighting (startup restores every session)', () => {
    expect(decidePush(undefined, v('approval'))).toBeNull();
  });
});

describe('settle, still-applies and cooldown rules', () => {
  it('sends a real permission request at once and waits out the timeout guess', () => {
    expect(settleMs('approval', v('approval', { approvalSource: 'permission_request' }))).toBe(0);
    expect(settleMs('approval', v('approval', { approvalSource: 'notification' }))).toBe(0);
    expect(settleMs('approval', v('approval', { approvalSource: 'timer' }))).toBe(10_000);
    expect(settleMs('approval', v('approval'))).toBe(10_000);
    expect(settleMs('input', v('input'))).toBe(5_000);
    expect(settleMs('finished', v('waiting'))).toBe(8_000);
    expect(settleMs('interrupted', v('waiting'))).toBe(3_000);
  });

  it('a finished turn no longer applies once it was interrupted or the queue moved on', () => {
    expect(stillApplies('finished', v('waiting'))).toBe(true);
    expect(stillApplies('finished', v('idle'))).toBe(true);
    expect(stillApplies('finished', v('prompting'))).toBe(false);
    expect(stillApplies('finished', v('waiting', { hasInterruption: true }))).toBe(false);
  });

  it('cooldowns grow with how routine the event is', () => {
    expect(cooldownMs('approval')).toBe(60_000);
    expect(cooldownMs('finished')).toBe(120_000);
    expect(cooldownMs('interrupted')).toBe(300_000);
  });
});

// ── The notifier with injected clock, timers and sink ──────────────────────────────────────────────

const SECRET_PROMPT = 'deploy with AWS_SECRET_ACCESS_KEY=abc123';
const SECRET_DETAIL = 'rm -rf / --token=sk-live-123';

function session(over: Partial<Session> = {}): Session {
  return {
    sessionId: 's1', status: 'working', title: 'Fix login bug', projectName: 'agent-manager', remoteVisible: true,
    pendingTool: 'Bash', pendingToolDetail: SECRET_DETAIL, currentPrompt: SECRET_PROMPT, interruption: null, muted: false,
    ...over,
  } as unknown as Session;
}

let clock: number;
let timers: Array<{ at: number; fn: () => void; cancelled: boolean }>;
let live: Map<string, Session>;
let sent: PushMessage[];
let sinkEnabled: boolean;
let errors: string[];
let notifier: ReturnType<typeof createPushNotifier>;

function advance(ms: number): void {
  clock += ms;
  for (const t of timers.filter((x) => !x.cancelled && x.at <= clock)) {
    t.cancelled = true;
    t.fn();
  }
}

/** Put a session in the live store and broadcast it, as the server does. */
function update(over: Partial<Session>): void {
  const next = session({ ...live.get('s1'), ...over });
  live.set(next.sessionId, next);
  notifier.onBroadcast({ type: 'session_update', session: next });
}

beforeEach(() => {
  clock = 1_000_000;
  timers = [];
  live = new Map();
  sent = [];
  sinkEnabled = true;
  errors = [];
  notifier = createPushNotifier({
    getSession: (id) => live.get(id) ?? null,
    canNotify: (s) => s.remoteVisible === true,
    sink: () => (sinkEnabled ? { notify: async (m) => { sent.push(m); } } : null),
    now: () => clock,
    setTimer: (fn, ms) => { const t = { at: clock + ms, fn, cancelled: false }; timers.push(t); return t; },
    clearTimer: (h) => { (h as { cancelled: boolean }).cancelled = true; },
    onError: (m) => errors.push(m),
  });
  update({ status: 'working' }); // first sighting
});

describe('createPushNotifier', () => {
  it('a real permission request notifies at once, with the title and tool name only', () => {
    update({ status: 'approval', approvalSource: 'permission_request' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'approval', sessionRef: 's1', title: 'Fix login bug', toolName: 'Bash', collapseKey: 's1' });
    const json = JSON.stringify(sent[0]);
    expect(json).not.toContain(SECRET_PROMPT);
    expect(json).not.toContain('sk-live-123');
  });

  it('the timeout guess waits 10 s and is dropped when the command finishes first', () => {
    update({ status: 'approval', approvalSource: 'timer' });
    advance(8_000);
    update({ status: 'working' }); // PostToolUse arrived: it was an auto-approved long command
    advance(5_000);
    expect(sent).toHaveLength(0);
  });

  it('the timeout guess still notifies when the session is really stuck', () => {
    update({ status: 'approval', approvalSource: 'timer' });
    advance(10_000);
    expect(sent.map((m) => m.kind)).toEqual(['approval']);
  });

  it('finished waits 8 s and is cancelled when a queued prompt fires', () => {
    update({ status: 'waiting' });
    advance(2_000);
    update({ status: 'prompting' });
    advance(10_000);
    expect(sent).toHaveLength(0);
  });

  it('a finished turn that asks for "proceed" is sent as waiting for your input, without a tool name', () => {
    update({ status: 'waiting', pendingProceedAt: clock });
    advance(8_000);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'input', sessionRef: 's1', title: 'Fix login bug', ttlSeconds: 600 });
    expect(sent[0].toolName).toBeUndefined(); // pendingTool is a leftover from the turn, not what it waits on
  });

  it('a proceed reply owed is still noticed when the answer was read after the Stop (transcript retry)', () => {
    update({ status: 'waiting' });
    advance(600);
    update({ pendingProceedAt: clock });
    advance(8_000);
    expect(sent.map((m) => m.kind)).toEqual(['input']);
  });

  it('a proceed answered within the settle sends nothing', () => {
    update({ status: 'waiting', pendingProceedAt: clock });
    advance(3_000);
    update({ status: 'prompting', pendingProceedAt: null });
    advance(10_000);
    expect(sent).toHaveLength(0);
  });

  it('a plain finished turn is still "finished"', () => {
    update({ status: 'waiting', pendingProceedAt: null });
    advance(8_000);
    expect(sent.map((m) => m.kind)).toEqual(['finished']);
  });

  it('a 529 ends with interrupted, not finished', () => {
    update({ status: 'waiting' });
    advance(1_000);
    update({ interruption: { line: 'API Error: 529 overloaded', kind: 'overloaded', detectedAt: clock } as Session['interruption'] });
    advance(10_000);
    expect(sent.map((m) => m.kind)).toEqual(['interrupted']);
  });

  it('a hidden session never notifies', () => {
    update({ remoteVisible: false });
    update({ status: 'approval', approvalSource: 'permission_request' });
    update({ status: 'working' });
    update({ status: 'waiting' });
    advance(60_000);
    expect(sent).toHaveLength(0);
  });

  it('a muted session stays silent', () => {
    update({ muted: true });
    update({ status: 'approval', approvalSource: 'permission_request' });
    expect(sent).toHaveLength(0);
  });

  it('follows the alert level when it is given one: a level that does not push stays silent, live at send time', () => {
    let pushes = false;
    notifier = createPushNotifier({
      getSession: (id) => live.get(id) ?? null,
      canNotify: () => true,
      pushAllowed: () => pushes,
      sink: () => ({ notify: async (m) => { sent.push(m); } }),
      now: () => clock,
      setTimer: (fn, ms) => { const t = { at: clock + ms, fn, cancelled: false }; timers.push(t); return t; },
      clearTimer: (h) => { (h as { cancelled: boolean }).cancelled = true; },
    });
    update({ status: 'working' });
    update({ status: 'approval', approvalSource: 'permission_request' });
    expect(sent).toHaveLength(0);
    // The level is read on the live session when the push would go: a level raised meanwhile pushes the next one.
    pushes = true;
    update({ status: 'working', muted: true });
    update({ status: 'input' });
    advance(10_000);
    expect(sent.map((m) => m.kind)).toEqual(['input']);
  });

  it('with no backend connected nothing is sent and nothing throws', () => {
    sinkEnabled = false;
    expect(() => update({ status: 'approval', approvalSource: 'permission_request' })).not.toThrow();
    expect(sent).toHaveLength(0);
  });

  it('respects the cooldown, then notifies again', () => {
    update({ status: 'approval', approvalSource: 'permission_request' });
    update({ status: 'working' });
    advance(30_000);
    update({ status: 'approval', approvalSource: 'permission_request' });
    expect(sent).toHaveLength(1);
    update({ status: 'working' });
    advance(31_000);
    update({ status: 'approval', approvalSource: 'permission_request' });
    expect(sent).toHaveLength(2);
  });

  it('keeps one pending notification per session and kind', () => {
    update({ status: 'input' });
    update({ status: 'input', pendingTool: 'AskUserQuestion' });
    advance(6_000);
    expect(sent.map((m) => m.kind)).toEqual(['input']);
    expect(notifier.pendingCount()).toBe(0);
  });

  it('a failed send is reported without the title', async () => {
    notifier = createPushNotifier({
      getSession: (id) => live.get(id) ?? null,
      canNotify: () => true,
      sink: () => ({ notify: async () => { throw new Error('backend offline'); } }),
      now: () => clock,
      onError: (m) => errors.push(m),
    });
    notifier.onBroadcast({ type: 'session_update', session: live.get('s1') });
    update({ status: 'approval', approvalSource: 'permission_request' });
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toEqual(['push approval failed: backend offline']);
    expect(errors.join(' ')).not.toContain('Fix login bug');
  });

  it('ignores other broadcasts', () => {
    notifier.onBroadcast({ type: 'queue_update' });
    notifier.onBroadcast({ type: 'session_update' });
    expect(sent).toHaveLength(0);
  });
});

describe('buildPushMessage', () => {
  it('falls back to the project name, strips control characters and caps the title', () => {
    const m = buildPushMessage('finished', session({ title: '', projectName: 'proj\u0007' + 'x'.repeat(200) }), 'm1')!;
    expect(m.title.startsWith('proj x')).toBe(true);
    expect(m.title.length).toBeLessThanOrEqual(80);
    expect(m.toolName).toBeUndefined(); // only approval/input carry a tool name
  });

  it('refuses a session id the backend schema would reject', () => {
    expect(buildPushMessage('approval', session({ sessionId: 'has spaces' }), 'm1')).toBeNull();
  });

  it('keeps only safe characters of the tool name', () => {
    const m = buildPushMessage('approval', session({ pendingTool: 'mcp__github__create_issue <script>' }), 'm1')!;
    expect(m.toolName).toBe('mcp__github__create_issuescript');
  });
});

describe('notifyAlert: an alert a central raised (Nov 26 2026)', () => {
  it('pushes at once as "needs you", with the title only: never the alert’s text or a tool', () => {
    update({ status: 'working', pendingTool: 'Bash' });
    notifier.notifyAlert('s1');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'input', sessionRef: 's1', title: 'Fix login bug' });
    expect(sent[0].toolName).toBeUndefined();
  });

  it('never pushes for a hidden or unknown session, or without a backend', () => {
    update({ remoteVisible: false });
    notifier.notifyAlert('s1');
    notifier.notifyAlert('nobody');
    update({ remoteVisible: true });
    sinkEnabled = false;
    notifier.notifyAlert('s1');
    expect(sent).toHaveLength(0);
  });

  it('pushes one alert a minute per session', () => {
    notifier.notifyAlert('s1');
    advance(30_000);
    notifier.notifyAlert('s1');
    expect(sent).toHaveLength(1);
    advance(31_000);
    notifier.notifyAlert('s1');
    expect(sent).toHaveLength(2);
  });
});

describe('push status (Dec 24 2026: the Mac says what became of the last push)', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  function withSink(notify: (m: PushMessage) => Promise<unknown>) {
    notifier = createPushNotifier({
      getSession: (id) => live.get(id) ?? null,
      canNotify: (s) => s.remoteVisible === true,
      sink: () => (sinkEnabled ? { notify: notify as never } : null),
      now: () => clock,
      setTimer: (fn, ms) => { const t = { at: clock + ms, fn, cancelled: false }; timers.push(t); return t; },
      clearTimer: (h) => { (h as { cancelled: boolean }).cancelled = true; },
      onError: (m) => errors.push(m),
    });
    update({ status: 'working' });
  }

  it('is null before any push', () => {
    expect(notifier.status()).toBeNull();
  });

  it('is on after a delivered approval', async () => {
    withSink(async () => ({ sent: 1, failed: 0, disabled: 0 }));
    update({ status: 'approval', approvalSource: 'permission_request' });
    await flush();
    expect(notifier.status()).toEqual({ state: 'on', at: clock, kind: 'approval' });
  });

  it('says no phone signed up when the backend had nobody to send to', async () => {
    withSink(async () => ({ sent: 0, failed: 0, disabled: 0 }));
    update({ status: 'approval', approvalSource: 'permission_request' });
    await flush();
    expect(notifier.status()?.state).toBe('no_phones');
  });

  it('names a backend without push keys, and logs it once an hour, not once a push', async () => {
    const refusal = Object.assign(new Error('Push notifications are not configured on the backend.'), { code: 'push_unconfigured' });
    withSink(async () => { throw refusal; });
    update({ status: 'approval', approvalSource: 'permission_request' });
    await flush();
    expect(notifier.status()?.state).toBe('unconfigured');
    expect(errors).toHaveLength(1);
    // The next approval, past the 60 s cooldown: refused again, no second log line within the hour.
    update({ status: 'working' });
    advance(61_000);
    update({ status: 'approval', approvalSource: 'permission_request' });
    await flush();
    expect(errors).toHaveLength(1);
    update({ status: 'working' });
    advance(60 * 60_000);
    update({ status: 'approval', approvalSource: 'permission_request' });
    await flush();
    expect(errors).toHaveLength(2);
    expect(errors.join(' ')).not.toContain('Fix login bug');
  });

  it('says not connected when a push was due and no AASC Cloud sink exists', () => {
    sinkEnabled = false;
    update({ status: 'approval', approvalSource: 'permission_request' });
    expect(notifier.status()).toEqual({ state: 'not_connected', at: clock, kind: 'approval' });
  });

  it('a collapsed second push keeps "on" and logs nothing', async () => {
    let n = 0;
    withSink(async () => {
      n += 1;
      if (n === 1) return { sent: 1, failed: 0, disabled: 0 };
      throw Object.assign(new Error('A notification for this event was just sent.'), { code: 'push_collapsed' });
    });
    update({ status: 'approval', approvalSource: 'permission_request' });
    await flush();
    update({ status: 'waiting' });
    advance(8_000);
    await flush();
    expect(n).toBe(2);
    expect(notifier.status()?.state).toBe('on');
    expect(errors).toHaveLength(0);
  });

  it('a slow answer to an older push never overwrites a newer outcome', async () => {
    let release: (v: unknown) => void = () => {};
    withSink(() => new Promise((r) => { release = r; }));
    update({ status: 'approval', approvalSource: 'permission_request' }); // in flight
    sinkEnabled = false;
    update({ status: 'working' });
    advance(61_000);
    update({ status: 'approval', approvalSource: 'permission_request' }); // due, no sink
    expect(notifier.status()?.state).toBe('not_connected');
    release({ sent: 1, failed: 0, disabled: 0 });
    await flush();
    expect(notifier.status()?.state).toBe('not_connected');
  });

  it('a proceed ask records its status as input', async () => {
    withSink(async () => ({ sent: 1, failed: 0, disabled: 0 }));
    update({ status: 'waiting', pendingProceedAt: clock } as Partial<Session>);
    advance(8_000);
    await flush();
    expect(notifier.status()?.kind).toBe('input');
  });
});
