// test/promptScreenGuard.test.ts — the Mac looks at the terminal while it sends a prompt (Dec 24 2026).
// After an account switch, an older Claude session answered the first message with a question no hook reports, and
// AASC's repeated Enter picked an answer in it: five sessions closed in half an hour. An open /btw panel swallowed whole
// prompts, and a message stopped before Claude's first word went out glued to the next one.
// The CLI here is a fake that behaves as Claude Code 2.1.357 did on a test bench (its real screens: promptOnScreen.test.ts).
// Nothing reaches a real terminal or process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import {
  createPromptSubmitter, SUBMIT_ENTER_DELAY_MS, SUBMIT_GIVE_UP_GRACE_MS, SUBMIT_RETRY_AFTER_MS,
  type PromptRequest, type PromptResult, type PromptSessionView, type PromptSubmitDeps,
} from '../server/promptSubmit.js';
import { EMPTY_AGAIN_MS, FIRST_LOOK_MS, LOOK_AGAIN_MS, QUESTION_GRACE_MS, SHOW_WAIT_MS } from '../server/promptScreenGuard.js';
import { emitTerminalHook, onTerminalHook, _resetHookSignalsForTests } from '../server/hookSignals.js';
import type { PromptOnScreen, TypedPrompt } from '../server/promptOnScreen.js';

const T = 'term-1';
const LAST_RETRY = SUBMIT_RETRY_AFTER_MS[SUBMIT_RETRY_AFTER_MS.length - 1];
/** By now a prompt the CLI took is known to be taken, without any hook. */
const TAKEN_BY = FIRST_LOOK_MS + EMPTY_AGAIN_MS;
/** A hook goes through a file before it reaches the server. */
const HOOK_MS = 50;

/** A CLI as its input box behaves. */
interface FakeCli {
  box: string;
  /** A question, menu or panel covers the box: text is lost on it, an Enter answers it. */
  covered: boolean;
  /** Enters it swallows before one counts. */
  swallow: number;
  /** Typed text shows (and lands) this much later. */
  slowMs: number;
  readable: boolean;
  clears: boolean;
  /** Prompts it took, and Enters that landed in a question. */
  taken: string[];
  answers: number;
  /** What taking a prompt does: its UserPromptSubmit hook a moment later, unless a test says otherwise. */
  onTake: (text: string) => unknown;
}

let cli: FakeCli;
let t0 = 0;
let writes: Array<{ at: number; data: string }>;
let session: PromptSessionView;

const typedOf = (p: TypedPrompt): string => [...(p.text ? [p.text] : []), ...(p.imagePaths ?? [])].join('\n');

function view(p: TypedPrompt): PromptOnScreen {
  if (!cli.readable) return 'unreadable';
  if (cli.covered) return 'menu';
  if (cli.box === '') return 'box-empty';
  if (cli.box === typedOf(p)) return 'in-box';
  return cli.box.includes(typedOf(p)) ? 'mixed' : 'other-text';
}

function press(data: string): void {
  if (data !== '\r') {
    if (cli.covered) return;
    if (cli.slowMs > 0) setTimeout(() => { cli.box += data; }, cli.slowMs);
    else cli.box += data;
    return;
  }
  if (cli.covered) { cli.answers += 1; return; }
  if (cli.swallow > 0) { cli.swallow -= 1; return; }
  if (cli.box === '') return;
  const text = cli.box;
  cli.box = '';
  cli.taken.push(text);
  cli.onTake(text);
}

function hook(event: string, status: string): void {
  session = { ...session, status };
  emitTerminalHook(event, { sessionId: session.sessionId, terminalId: T, status, userCancelledAt: session.userCancelledAt ?? null });
}

function sender(extra: Partial<PromptSubmitDeps> = {}) {
  return createPromptSubmitter({
    write: (_t, data) => { writes.push({ at: Date.now() - t0, data }); press(data); return true; },
    getSession: () => session,
    isAgentForeground: () => true,
    onTerminalHook,
    look: async () => view,
    clearInput: async () => { if (cli.clears) cli.box = ''; return cli.clears; },
    ...extra,
  });
}

const req = (text: string, extra: Partial<PromptRequest> = {}): PromptRequest => ({ sessionId: 's1', terminalId: T, text, mode: 'now', ...extra });

/** The result once it is known. */
function track(p: Promise<PromptResult>): { result: PromptResult | null } {
  const box: { result: PromptResult | null } = { result: null };
  void p.then((r) => { box.result = r; });
  return box;
}

const enters = () => writes.filter((w) => w.data === '\r').map((w) => w.at);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  t0 = Date.now();
  writes = [];
  session = { sessionId: 's1', terminalId: T, status: 'waiting', userCancelledAt: null };
  cli = { box: '', covered: false, swallow: 0, slowMs: 0, readable: true, clears: true, taken: [], answers: 0, onTake: () => setTimeout(() => hook('UserPromptSubmit', 'prompting'), HOOK_MS) };
  _resetHookSignalsForTests();
});

afterEach(() => vi.useRealTimers());

describe('an Enter never lands in a question', () => {
  it('stops at a question that opened instead of a turn, and presses nothing in it', async () => {
    cli.onTake = () => { cli.covered = true; };
    const sent = track(sender().submit(req('go on')));
    await pass(SUBMIT_ENTER_DELAY_MS + FIRST_LOOK_MS + QUESTION_GRACE_MS);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: true, why: 'question' });
    await pass(180_000);
    expect(cli.answers).toBe(0);
    expect(enters()).toEqual([SUBMIT_ENTER_DELAY_MS]);
  });

  it('but not at the prompt’s own turn asking before its hook arrived (a loaded Mac)', async () => {
    cli.onTake = () => { cli.covered = true; setTimeout(() => hook('UserPromptSubmit', 'prompting'), 3_000); };
    const sent = track(sender().submit(req('ask me something')));
    await pass(SUBMIT_ENTER_DELAY_MS + 3_000);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
  });

  it('also when the question comes up while it waits to press Enter again', async () => {
    cli.swallow = 1;
    const sent = track(sender().submit(req('go on')));
    await pass(SUBMIT_ENTER_DELAY_MS + 2_000);
    cli.covered = true;
    await pass(180_000);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: true, why: 'question' });
    expect(cli.answers).toBe(0);
  });

  it('types nothing while a question, a menu or a /btw panel is open', async () => {
    cli.covered = true;
    const sent = track(sender().submit(req('go on')));
    await pass(0);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: false, why: 'question' });
    expect(writes).toEqual([]);
  });

  it('presses no first Enter into one that opened during the pause', async () => {
    const sent = track(sender().submit(req('go on')));
    await pass(500);
    cli.covered = true;
    await pass(180_000);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: true, why: 'question' });
    expect(cli.answers).toBe(0);
    expect(enters()).toEqual([]);
  });

  it('nor when the running turn asks for permission while the Mac looks at the screen', async () => {
    session = { ...session, status: 'working' };
    cli.onTake = () => {};
    cli.swallow = 1;
    let opens = false;
    // The look answers with what was there when it began; the question's hook is here before its answer.
    const look = async () => {
      if (!opens) return view;
      opens = false;
      cli.covered = true;
      session = { ...session, status: 'approval' };
      return (): PromptOnScreen => 'in-box';
    };
    const sent = track(sender({ look }).submit(req('also check the queue')));
    await pass(SUBMIT_ENTER_DELAY_MS + 2_000);
    opens = true;
    await pass(60_000);
    expect(cli.answers).toBe(0);
    expect(enters()).toEqual([1_000]);
    expect(sent.result).toBeNull();

    // Answered: the prompt still sits in the box, and now the Enter is safe.
    cli.covered = false;
    session = { ...session, status: 'working' };
    await pass(20_000);
    expect(cli.taken).toEqual(['also check the queue']);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
  });

  it('says so when the session’s own state reports the question', async () => {
    session = { ...session, status: 'approval' };
    const sent = track(sender().submit(req('go on')));
    await pass(0);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: false, why: 'question' });
  });
});

describe('Enter is pressed again only for text still in the input box', () => {
  it('once, when the first was swallowed', async () => {
    cli.swallow = 1;
    const sent = track(sender().submit(req('run the tests')));
    await pass(SUBMIT_ENTER_DELAY_MS + SUBMIT_RETRY_AFTER_MS[0] + HOOK_MS);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
    expect(cli.taken).toEqual(['run the tests']);
    await pass(180_000);
    expect(enters()).toEqual([1_000, 4_000]);
  });

  it('on the whole schedule while it stays there, then says where the prompt is', async () => {
    cli.swallow = 99;
    const sent = track(sender().submit(req('run the tests')));
    await pass(SUBMIT_ENTER_DELAY_MS + LAST_RETRY);
    expect(enters()).toEqual([1_000, ...SUBMIT_RETRY_AFTER_MS.map((ms) => 1_000 + ms)]);
    await pass(SUBMIT_GIVE_UP_GRACE_MS);
    expect(sent.result).toEqual({ outcome: 'gave-up', typed: true, why: 'in-box' });
  });

  it('never when someone types behind it: their half sentence would go too', async () => {
    cli.swallow = 1;
    const sent = track(sender().submit(req('run the tests')));
    await pass(SUBMIT_ENTER_DELAY_MS + 1_500);
    cli.box += ' and then';
    await pass(180_000);
    expect(sent.result).toEqual({ outcome: 'gave-up', typed: true, why: 'in-box' });
    expect(enters()).toEqual([1_000]);
  });

  it('never once the user pressed Esc after the send', async () => {
    cli.swallow = 1;
    const sent = track(sender().submit(req('run the tests')));
    await pass(SUBMIT_ENTER_DELAY_MS + 1_500);
    session = { ...session, userCancelledAt: Date.now() };
    await pass(180_000);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: true, why: 'in-box' });
    expect(enters()).toEqual([1_000]);
  });

  it('never on a screen it cannot read, or could not get', async () => {
    cli.swallow = 1;
    cli.readable = false;
    const sent = track(sender().submit(req('run the tests')));
    await pass(180_000);
    expect(sent.result).toMatchObject({ outcome: 'gave-up', typed: true });
    expect(enters()).toEqual([1_000]);

    writes = [];
    t0 = Date.now();
    cli.swallow = 1;
    cli.box = '';
    track(sender({ look: async () => { throw new Error('no screen'); } }).submit(req('run the tests')));
    await pass(180_000);
    expect(enters()).toEqual([1_000]);
  });

  it('not when the prompt’s hook arrives while it is looking', async () => {
    let answer: (p: PromptOnScreen) => void = () => {};
    let slow = false;
    const look = async () => (slow ? new Promise<(p: TypedPrompt) => PromptOnScreen>((resolve) => { answer = (v) => resolve(() => v); }) : view);
    cli.swallow = 1;
    const sent = track(sender({ look }).submit(req('run the tests')));
    await pass(SUBMIT_ENTER_DELAY_MS + 2_000);
    slow = true;
    await pass(1_000);
    hook('UserPromptSubmit', 'prompting');
    answer('in-box');
    await pass(60_000);
    expect(sent.result?.outcome).toBe('submitted');
    expect(enters()).toEqual([1_000]);
  });

  it('keeps the old schedule for a CLI whose screen it does not know', async () => {
    cli.swallow = 99;
    track(sender({ look: async () => null }).submit(req('run the tests')));
    await pass(SUBMIT_ENTER_DELAY_MS + LAST_RETRY);
    expect(enters()).toEqual([1_000, ...SUBMIT_RETRY_AFTER_MS.map((ms) => 1_000 + ms)]);
  });
});

describe('a box that emptied means the agent has it', () => {
  it('while its Stop hooks run and no hook has said so yet', async () => {
    cli.onTake = () => {};
    const sent = track(sender().submit(req('next task')));
    await pass(SUBMIT_ENTER_DELAY_MS + FIRST_LOOK_MS);
    expect(sent.result).toBeNull();
    await pass(EMPTY_AGAIN_MS);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
    await pass(180_000);
    expect(enters()).toEqual([1_000]);
  });

  it('while it works: the message is in its own queue, long before the turn ends', async () => {
    session = { ...session, status: 'working' };
    cli.onTake = () => {};
    const sent = track(sender().submit(req('also check the queue')));
    await pass(SUBMIT_ENTER_DELAY_MS + 300);
    hook('PreToolUse', 'working');
    await pass(TAKEN_BY);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
  });

  it('while it works and the first Enter was swallowed: pressed again without waiting for the turn', async () => {
    session = { ...session, status: 'working' };
    cli.onTake = () => {};
    cli.swallow = 1;
    const sent = track(sender().submit(req('also check the queue')));
    await pass(SUBMIT_ENTER_DELAY_MS + SUBMIT_RETRY_AFTER_MS[1] + EMPTY_AGAIN_MS);
    expect(enters()).toEqual([1_000, 4_000]);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
  });

  it('when someone types their next words right after it', async () => {
    session = { ...session, status: 'working' };
    cli.onTake = () => { cli.box = 'something of mine'; };
    const sent = track(sender().submit(req('also check the queue')));
    await pass(SUBMIT_ENTER_DELAY_MS + TAKEN_BY);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
  });

  it('but the running turn’s own question says nothing: it waits until that is answered', async () => {
    session = { ...session, status: 'working' };
    cli.onTake = () => { cli.covered = true; };
    const sent = track(sender().submit(req('also check the queue')));
    await pass(60_000);
    expect(sent.result).toBeNull();
    cli.covered = false;
    await pass(10_000);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
    expect(cli.answers).toBe(0);
    expect(enters()).toEqual([1_000]);
  });

  it('but never for a prompt that was not seen there', async () => {
    const dropped = track(sender({ write: (_t, data) => { writes.push({ at: Date.now() - t0, data }); return true; } }).submit(req('lost')));
    await pass(SUBMIT_ENTER_DELAY_MS + SHOW_WAIT_MS + LAST_RETRY + SUBMIT_GIVE_UP_GRACE_MS + LOOK_AGAIN_MS);
    expect(dropped.result).toEqual({ outcome: 'gave-up', typed: true, why: 'not-shown' });
    expect(enters()).toHaveLength(1);
  });
});

describe('the first Enter waits for the text', () => {
  it('until a slow paste shows, instead of being swallowed by it', async () => {
    cli.slowMs = 1_800;
    const sent = track(sender().submit(req('look at this', { imagePaths: ['/tmp/q/a.png'] })));
    await pass(2_500);
    expect(enters()).toEqual([2_500]);
    await pass(HOOK_MS);
    expect(sent.result?.outcome).toBe('submitted');

    writes = [];
    t0 = Date.now();
    session = { ...session, status: 'waiting' };
    cli.slowMs = 1_800;
    track(sender().submit(req('and this')));
    await pass(1_000);
    expect(enters()).toEqual([]);
    await pass(1_000);
    expect(enters()).toEqual([2_000]);
    expect(cli.taken).toEqual(['look at this\n/tmp/q/a.png', 'and this']);
  });
});

describe('two prompts never go as one', () => {
  it('sent again while its text is still there, only the Enter is missing', async () => {
    cli.box = 'run the tests';
    const sent = track(sender().submit(req('run the tests')));
    await pass(0);
    expect(writes).toEqual([{ at: 0, data: '\r' }]);
    await pass(HOOK_MS);
    expect(sent.result).toEqual({ outcome: 'submitted', typed: true });
    expect(cli.taken).toEqual(['run the tests']);
  });

  it('clears what an earlier prompt of this Mac left in the box', async () => {
    const mac = sender();
    cli.swallow = 6;
    const first = track(mac.submit(req('first one')));
    await pass(SUBMIT_ENTER_DELAY_MS + LAST_RETRY + SUBMIT_GIVE_UP_GRACE_MS);
    expect(first.result).toEqual({ outcome: 'gave-up', typed: true, why: 'in-box' });
    cli.swallow = 0;
    const second = track(mac.submit(req('second one')));
    await pass(SUBMIT_ENTER_DELAY_MS + HOOK_MS);
    expect(second.result?.outcome).toBe('submitted');
    expect(cli.taken).toEqual(['second one']);
  });

  it('clears a message that Esc put back: stopped before the agent’s first word', async () => {
    session = { ...session, currentPrompt: 'think about alpha' };
    cli.box = 'think about alpha';
    track(sender().submit(req('now beta')));
    await pass(SUBMIT_ENTER_DELAY_MS);
    expect(cli.taken).toEqual(['now beta']);
  });

  it('types nothing when that does not clear', async () => {
    session = { ...session, currentPrompt: 'think about alpha' };
    cli.box = 'think about alpha';
    cli.clears = false;
    const sent = track(sender().submit(req('now beta')));
    await pass(0);
    expect(sent.result).toEqual({ outcome: 'stopped', typed: false, why: 'in-box' });
    expect(writes).toEqual([]);
  });

  it('leaves words alone that this Mac did not type', async () => {
    cli.box = 'half a sentence ';
    const cleared = vi.fn(async () => true);
    track(sender({ clearInput: cleared }).submit(req('hello')));
    await pass(SUBMIT_ENTER_DELAY_MS);
    expect(cleared).not.toHaveBeenCalled();
    expect(cli.taken).toEqual(['half a sentence hello']);
  });

  it('one waiting behind another goes once that one is taken, or cleared away', async () => {
    const mac = sender();
    cli.onTake = () => {};
    track(mac.submit(req('one')));
    const two = track(mac.submit(req('two')));
    await pass(SUBMIT_ENTER_DELAY_MS + TAKEN_BY + SUBMIT_ENTER_DELAY_MS + TAKEN_BY);
    expect(cli.taken).toEqual(['one', 'two']);
    expect(two.result?.outcome).toBe('submitted');

    cli.taken = [];
    cli.swallow = 6;
    track(mac.submit(req('three')));
    const four = track(mac.submit(req('four')));
    await pass(SUBMIT_ENTER_DELAY_MS + LAST_RETRY + SUBMIT_GIVE_UP_GRACE_MS + SUBMIT_ENTER_DELAY_MS + TAKEN_BY);
    expect(four.result?.outcome).toBe('submitted');
    expect(cli.taken).toEqual(['four']);
  });
});

describe('a slash command', () => {
  it('is entered again while it still sits in the box', async () => {
    cli.swallow = 1;
    cli.onTake = () => {};
    const sent = track(sender().submit(req('/clear')));
    await pass(SUBMIT_ENTER_DELAY_MS + SUBMIT_RETRY_AFTER_MS[1]);
    expect(enters()).toEqual([1_000, 4_000]);
    expect(sent.result).toEqual({ outcome: 'unconfirmed', typed: true });
    expect(cli.taken).toEqual(['/clear']);
  });

  it('never gets an Enter for the menu it opened', async () => {
    cli.onTake = () => { cli.covered = true; };
    const sent = track(sender().submit(req('/model')));
    await pass(180_000);
    expect(sent.result).toEqual({ outcome: 'unconfirmed', typed: true });
    expect(cli.answers).toBe(0);
    expect(enters()).toEqual([1_000]);
  });
});
