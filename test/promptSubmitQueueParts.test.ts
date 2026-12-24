// test/promptSubmitQueueParts.test.ts — what the queue needed of the Mac's sender (Dec 24 2026):
//   - an agent behind ssh or tmux: the window used to type into any terminal, so those sessions' queues must go on
//     working, but a shell must never get a prompt as a command;
//   - Auto-Enter off: type it, press nothing, and leave the words alone afterwards;
//   - a look at the terminal before an item shows as being sent.
// The CLI is a fake; nothing reaches a real terminal or process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import {
  createPromptSubmitter, BEHIND_WAIT_MS, SUBMIT_ENTER_DELAY_MS, SUBMIT_RETRY_AFTER_MS,
  type PromptRequest, type PromptResult, type PromptSessionView, type PromptSubmitDeps,
} from '../server/promptSubmit.js';
import { emitTerminalHook, onTerminalHook, _resetHookSignalsForTests } from '../server/hookSignals.js';
import type { PromptOnScreen, TypedPrompt } from '../server/promptOnScreen.js';

const T = 'term-1';

let writes: string[];
let session: PromptSessionView;
/** The program in front: the agent itself, or ssh/tmux carrying it, or a shell. */
let front: 'agent' | 'carrier' | 'shell';
let behind: Array<'agent' | 'shell' | 'unclear' | 'unread'>;
let box: string;
let covered: boolean;
let readable: boolean;

function view(p: TypedPrompt): PromptOnScreen {
  if (!readable) return 'unreadable';
  if (covered) return 'menu';
  if (box === '') return 'box-empty';
  return box === p.text ? 'in-box' : 'other-text';
}

function sender(extra: Partial<PromptSubmitDeps> = {}) {
  return createPromptSubmitter({
    write: (_t, data) => {
      writes.push(data);
      if (covered) return true;
      if (data !== '\r') { box += data; return true; }
      if (box === '') return true;
      box = '';
      setTimeout(() => {
        session = { ...session, status: 'prompting' };
        emitTerminalHook('UserPromptSubmit', { sessionId: 's1', terminalId: T, status: 'prompting', userCancelledAt: null });
      }, 50);
      return true;
    },
    getSession: () => session,
    isAgentForeground: () => front === 'agent',
    isCarried: () => front === 'carrier',
    // Each look takes the next entry; the last one stays.
    seeBehind: async () => (behind.length > 1 ? behind.shift()! : behind[0]),
    onTerminalHook,
    look: async () => view,
    clearInput: async () => { box = ''; return true; },
    ...extra,
  });
}

const req = (extra: Partial<PromptRequest> = {}): PromptRequest => ({ sessionId: 's1', terminalId: T, text: 'go on', mode: 'now', ...extra });

function track<R>(p: Promise<R>): { result: R | undefined } {
  const kept: { result: R | undefined } = { result: undefined };
  void p.then((r) => { kept.result = r; });
  return kept;
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const SENT = SUBMIT_ENTER_DELAY_MS + 5_000;

beforeEach(() => {
  vi.useFakeTimers();
  writes = [];
  session = { sessionId: 's1', terminalId: T, status: 'waiting', userCancelledAt: null };
  front = 'agent';
  behind = ['agent'];
  box = '';
  covered = false;
  readable = true;
  _resetHookSignalsForTests();
});

afterEach(() => vi.useRealTimers());

describe('an agent behind ssh or tmux', () => {
  beforeEach(() => { front = 'carrier'; });

  it('gets the prompt while the screen shows it', async () => {
    const sent = track<PromptResult>(sender().submit(req({ behind: 'seen' })));
    await pass(SENT);
    expect(writes).toEqual(['go on', '\r']);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
  });

  it('never where the caller may only reach an agent in front (a central)', async () => {
    const sent = track<PromptResult>(sender().submit(req()));
    await pass(SENT);
    expect(writes).toEqual([]);
    expect(sent.result).toMatchObject({ outcome: 'stopped', typed: false });
  });

  it.each(['seen', 'likely'] as const)('never at a shell prompt (%s)', async (how) => {
    behind = ['shell'];
    const sent = track<PromptResult>(sender().submit(req({ behind: how })));
    await pass(SENT);
    expect(writes).toEqual([]);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: false, why: 'no-agent' });
  });

  it.each(['seen', 'likely'] as const)('waits until it shows, then types (%s)', async (how) => {
    behind = ['unclear', 'unclear', 'agent'];
    track(sender().submit(req({ behind: how })));
    await pass(400);
    expect(writes).toEqual([]);
    await pass(SENT);
    expect(writes).toEqual(['go on', '\r']);
  });

  it.each(['seen', 'likely'] as const)('gives up when it never shows: a shell may hide behind a prompt AASC doesn’t know (%s)', async (how) => {
    behind = ['unclear'];
    const sent = track<PromptResult>(sender().submit(req({ behind: how })));
    await pass(BEHIND_WAIT_MS + 600);
    expect(writes).toEqual([]);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: false, why: 'no-agent' });
  });

  it('one whose screen AASC doesn’t know gets it from this Mac, never from a phone', async () => {
    behind = ['unread'];
    readable = false;
    track(sender().submit(req({ behind: 'likely' })));
    await pass(SENT);
    expect(writes).toEqual(['go on', '\r']);

    writes = [];
    const phone = track<PromptResult>(sender().submit(req({ behind: 'seen' })));
    await pass(BEHIND_WAIT_MS + 600);
    expect(writes).toEqual([]);
    expect(phone.result).toMatchObject({ outcome: 'stopped', why: 'no-agent' });
  });

  it('presses no Enter once ssh ended and the shell is in front', async () => {
    track(sender().submit(req({ behind: 'likely' })));
    await pass(SUBMIT_ENTER_DELAY_MS / 2);
    front = 'shell';
    await pass(SENT);
    expect(writes).toEqual(['go on']);
  });

  it('settles soon when no hook ever comes from there and its screen can’t be read', async () => {
    readable = false;
    const sent = track<PromptResult>(sender({ terminalHeard: () => false, write: (_t, data) => { writes.push(data); return true; } }).submit(req({ behind: 'likely' })));
    await pass(SUBMIT_ENTER_DELAY_MS + SUBMIT_RETRY_AFTER_MS[0] + 1_500);
    expect(writes).toEqual(['go on', '\r']);
    expect(sent.result).toEqual({ outcome: 'unconfirmed', typed: true });
  });
});

describe('Auto-Enter off', () => {
  it('types the prompt and presses nothing', async () => {
    const sent = track<PromptResult>(sender().submit(req({ enter: false })));
    await pass(SENT);
    expect(writes).toEqual(['go on']);
    expect(sent.result).toEqual({ outcome: 'unconfirmed', typed: true });
  });

  it('types nothing into an open question', async () => {
    covered = true;
    const sent = track<PromptResult>(sender().submit(req({ enter: false })));
    await pass(SENT);
    expect(writes).toEqual([]);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: false, why: 'question' });
  });

  it('leaves the words it typed for the person: the next prompt does not clear them', async () => {
    const clearInput = vi.fn(async () => true);
    const s = sender({ clearInput });
    track(s.submit(req({ enter: false })));
    await pass(SENT);
    track(s.submit(req({ text: 'and test it' })));
    await pass(SENT);
    expect(clearInput).not.toHaveBeenCalled();
  });

  it('does not type it twice when asked again', async () => {
    const s = sender();
    track(s.submit(req({ enter: false })));
    await pass(SENT);
    const again = track<PromptResult>(s.submit(req({ enter: false })));
    await pass(SENT);
    expect(writes).toEqual(['go on']);
    expect(again.result).toEqual({ outcome: 'unconfirmed', typed: true });
  });
});

describe('inTheWay: a look before an item shows as being sent', () => {
  const look = async (extra: Partial<PromptRequest> = {}) => {
    const seen = track(sender().inTheWay({ terminalId: T, ...extra }));
    await pass(BEHIND_WAIT_MS + 600);
    return seen.result;
  };

  it('nothing in the way, and nothing typed', async () => {
    expect(await look()).toBeNull();
    expect(writes).toEqual([]);
  });

  it('a question on the screen', async () => {
    covered = true;
    expect(await look()).toBe('question');
  });

  it('a shell where the agent behind ssh was', async () => {
    front = 'carrier';
    behind = ['shell'];
    expect(await look({ behind: 'likely' })).toBe('no-agent');
  });

  it('says nothing while another prompt is under way: this one waits for it', async () => {
    const s = sender();
    track(s.submit(req()));
    covered = true;
    const seen = track(s.inTheWay({ terminalId: T }));
    await pass(10);
    expect(seen.result).toBeNull();
  });
});
