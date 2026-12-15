import { describe, it, expect, vi } from 'vitest';
import { busyChoice, createSessionBrain, type SessionBrainDeps } from '../../server/voice/sessionBrain.js';
import { BrainError, type BrainEntry, type BrainSession } from '../../server/voice/brain.js';
import type { HookSignal } from '../../server/hookSignals.js';
import type { PromptRequest, PromptResult } from '../../server/promptSubmit.js';

const TARGET = { sessionId: 's-kts', title: 'KTS' };
const card = (over: Partial<BrainSession> = {}): BrainSession => ({
  sessionId: 's-kts', terminalId: 'term-9', status: 'waiting', title: 'KTS', projectName: 'kts',
  remoteVisible: true, centralId: '', lastActivityAt: 1, ...over,
});
const say = (text: string) => (tag: string) => `[AASC · voice ${tag}] ${text}`;

function deps(state: { session: BrainSession | null }) {
  const listeners = new Set<(s: HookSignal) => void>();
  const sent: PromptRequest[] = [];
  const d: SessionBrainDeps = {
    session: (id) => (id === 's-kts' ? state.session : null),
    submit: vi.fn(async (req: PromptRequest): Promise<PromptResult> => {
      sent.push(req);
      // The turn ends right after the CLI takes the prompt.
      setTimeout(() => { for (const l of [...listeners]) l({ event: 'Stop', sessionId: 's-kts', terminalId: 'term-9', status: 'waiting' } as HookSignal); }, 0);
      return { outcome: 'submitted', typed: true };
    }),
    onTerminalHook: (_t, l) => { listeners.add(l); return () => listeners.delete(l); },
    readEntries: async (): Promise<BrainEntry[]> => sent.flatMap((r) => [{ kind: 'user', text: r.text }, { kind: 'assistant', text: 'All 12 tests pass.' }]),
    sleep: async () => {},
  };
  return { d, sent };
}

describe('busyChoice', () => {
  it('reads "after" and "interrupt" in plain speech, and nothing else', () => {
    expect(busyChoice('Send it after')).toBe('after');
    expect(busyChoice('ok wait for it')).toBe('after');
    expect(busyChoice('Interrupt it please')).toBe('interrupt');
    expect(busyChoice('stop the turn')).toBe('interrupt');
    expect(busyChoice('what is the weather')).toBeNull();
  });
});

describe('createSessionBrain', () => {
  it('types into the called session itself and answers its reply', async () => {
    const state = { session: card() };
    const { d, sent } = deps(state);
    const brain = createSessionBrain(d, TARGET);
    await expect(brain.ask(say('run the tests'), { isLocal: true, request: 'run the tests' })).resolves.toBe('All 12 tests pass.');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sessionId: 's-kts', terminalId: 'term-9', mode: 'now' });
  });

  it('never types into a session showing a dialog', async () => {
    const { d, sent } = deps({ session: card({ status: 'approval' }) });
    const err = await createSessionBrain(d, TARGET).ask(say('yes'), { isLocal: true, request: 'yes' }).catch((e) => e);
    expect(err).toBeInstanceOf(BrainError);
    expect(err.code).toBe('at_dialog');
    expect(err.spoken).toMatch(/KTS is waiting on a question on the screen/);
    expect(sent).toHaveLength(0);
  });

  it('keeps a request while the session is busy; "after" sends it as is, "interrupt" with an Esc first', async () => {
    const state = { session: card({ status: 'working' }) };
    const { d, sent } = deps(state);
    const brain = createSessionBrain(d, TARGET);
    const busy = await brain.ask(say('check the logs'), { isLocal: true, request: 'check the logs' }).catch((e) => e);
    expect(busy.code).toBe('busy');
    expect(busy.spoken).toMatch(/Say "after".*"interrupt"/);
    expect(sent).toHaveLength(0);
    await brain.ask(say('after'), { isLocal: true, request: 'after' });
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/^\[AASC · voice \w+\] check the logs$/);
    expect(sent[0].mode).toBe('now');

    await brain.ask(say('look at the build'), { isLocal: true, request: 'look at the build' }).catch(() => {});
    await brain.ask(say('interrupt'), { isLocal: true, request: 'interrupt it' });
    expect(sent[1].text).toContain('look at the build');
    expect(sent[1].mode).toBe('interrupt');
  });

  it('drops the kept request when the person says something else', async () => {
    const state = { session: card({ status: 'working' }) };
    const { d, sent } = deps(state);
    const brain = createSessionBrain(d, TARGET);
    await brain.ask(say('check the logs'), { isLocal: true, request: 'check the logs' }).catch(() => {});
    state.session = card({ status: 'waiting' });
    await brain.ask(say('what did you change'), { isLocal: true, request: 'what did you change' });
    expect(sent.map((r) => r.text.includes('check the logs'))).toEqual([false]);
  });

  it('stops a phone call the moment the session is no longer shared, and an ended one', async () => {
    const state = { session: card({ remoteVisible: false }) as BrainSession | null };
    const { d, sent } = deps(state);
    const brain = createSessionBrain(d, TARGET);
    expect((await brain.ask(say('hi'), { isLocal: false, request: 'hi' }).catch((e) => e)).code).toBe('not_shared');
    state.session = card({ status: 'ended' });
    const ended = await brain.ask(say('hi'), { isLocal: true, request: 'hi' }).catch((e) => e);
    expect(ended.code).toBe('not_running');
    expect(ended.spoken).toMatch(/^KTS is not running/);
    expect(sent).toHaveLength(0);
  });
});

// Dec 15 2026: a new idea's routes (ideaRoute.ts), when the call has them.
describe('a session call with idea routes', () => {
  const withIdea = (state: { session: BrainSession | null }) => {
    const base = deps(state);
    const idea = vi.fn(async (route: { kind: string }, text: string) => `routed ${route.kind}: ${text}`);
    return { ...base, idea, d: { ...base.d, idea } as SessionBrainDeps };
  };

  it('a busy session lists the routes, and the reply sends the kept request there', async () => {
    const state = { session: card({ status: 'working' }) };
    const { d, sent, idea } = withIdea(state);
    const brain = createSessionBrain(d, TARGET);
    const busy = await brain.ask(say('add dark mode'), { isLocal: false, request: 'add dark mode' }).catch((e) => e);
    expect(busy.spoken).toMatch(/"queue it".*"new session".*"send it to".*"note it"/);
    expect(await brain.ask(say('queue it'), { isLocal: false, request: 'Queue it.' })).toBe('routed queue: add dark mode');
    expect(idea).toHaveBeenCalledWith({ kind: 'queue' }, 'add dark mode', 's-kts', false);
    expect(sent).toHaveLength(0);
  });

  it('"after" and "interrupt" still type it into the session', async () => {
    const state = { session: card({ status: 'working' }) };
    const { d, sent, idea } = withIdea(state);
    const brain = createSessionBrain(d, TARGET);
    await brain.ask(say('check the logs'), { isLocal: true, request: 'check the logs' }).catch(() => {});
    await brain.ask(say('after'), { isLocal: true, request: 'after' });
    expect(sent[0].text).toContain('check the logs');
    expect(idea).not.toHaveBeenCalled();
  });

  it('a route said first goes there whatever the session is doing; a route word mid-sentence does not', async () => {
    const state = { session: card({ status: 'waiting' }) };
    const { d, sent, idea } = withIdea(state);
    const brain = createSessionBrain(d, TARGET);
    expect(await brain.ask(say('x'), { isLocal: true, request: 'Send to website, update the footer.' })).toBe('routed send-to: update the footer.');
    expect(idea.mock.calls[0][0]).toEqual({ kind: 'send-to', target: 'website' });
    await brain.ask(say('note it down that the build failed'), { isLocal: true, request: 'note it down that the build failed' });
    expect(idea).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
  });
});
