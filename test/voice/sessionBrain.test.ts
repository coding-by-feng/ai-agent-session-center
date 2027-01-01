import { describe, it, expect, vi } from 'vitest';
import { busyChoice, createSessionBrain, followTarget, type SessionBrainDeps } from '../../server/voice/sessionBrain.js';
import { putBackRows, wordsOf, type CallRow } from '../../server/voice/callRows.js';
import type { CallAttachment } from '../../server/voice/callAttach.js';
import { BrainError, createBrain, type BrainDeps, type BrainEntry, type BrainSession } from '../../server/voice/brain.js';
import type { HookSignal } from '../../server/hookSignals.js';
import type { PromptRequest, PromptResult } from '../../server/promptSubmit.js';

const TARGET = { sessionId: 's-kts', title: 'KTS' };
const card = (over: Partial<BrainSession> = {}): BrainSession => ({
  sessionId: 's-kts', terminalId: 'term-9', status: 'waiting', title: 'KTS', projectName: 'kts',
  remoteVisible: true, centralId: '', lastActivityAt: 1, ...over,
});
const say = (text: string) => (tag: string) => `[AASC · voice ${tag}] ${text}`;
const composeFor = (words: string, tag: string) => say(words)(tag);

function deps(state: { session: BrainSession | null }) {
  const listeners = new Set<(s: HookSignal) => void>();
  const sent: PromptRequest[] = [];
  const d: SessionBrainDeps = {
    session: (id) => (id === 's-kts' ? state.session : null),
    submit: vi.fn(async (req: PromptRequest): Promise<PromptResult> => {
      sent.push(req);
      // The turn ends right after the CLI takes the prompt.
      setTimeout(() => {
        const was = state.session;
        if (was?.status === 'working') state.session = { ...was, status: 'waiting' };
        for (const l of [...listeners]) l({ event: 'Stop', sessionId: 's-kts', terminalId: 'term-9', status: 'waiting' } as HookSignal);
      }, 0);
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
    expect(busyChoice('Send it after')).toBe('send');
    expect(busyChoice('ok wait for it')).toBe('send');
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
    await expect(brain.ask(say('run the tests'), { isLocal: true, request: 'run the tests', composeFor })).resolves.toBe('All 12 tests pass.');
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
    const busy = await brain.ask(say('check the logs'), { isLocal: true, request: 'check the logs', composeFor }).catch((e) => e);
    expect(busy.code).toBe('busy');
    expect(busy.spoken).toMatch(/Say "send it".*"interrupt"/);
    expect(sent).toHaveLength(0);
    await brain.ask(say('after'), { isLocal: true, request: 'after', composeFor });
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/^\[AASC · voice \w+\] check the logs$/);
    expect(sent[0].mode).toBe('now');

    state.session = card({ status: 'working' });
    await brain.ask(say('look at the build'), { isLocal: true, request: 'look at the build', composeFor }).catch(() => {});
    await brain.ask(say('interrupt'), { isLocal: true, request: 'interrupt it', composeFor });
    expect(sent[1].text).toContain('look at the build');
    expect(sent[1].mode).toBe('interrupt');
  });

  it('adds what is said next to the kept words, and sends it all once the session is free (Dec 27 2026)', async () => {
    const state = { session: card({ status: 'working' }) };
    const { d, sent } = deps(state);
    const brain = createSessionBrain(d, TARGET);
    await brain.ask(say('check the logs'), { isLocal: true, request: 'check the logs', composeFor }).catch(() => {});
    state.session = card({ status: 'waiting' });
    await brain.ask(say('and the build'), { isLocal: true, request: 'and the build', composeFor });
    expect(sent.map((r) => r.text.replace(/^\[.*?\] /, ''))).toEqual(['check the logs. and the build']);
  });

  it('stops a phone call the moment the session is no longer shared, and an ended one', async () => {
    const state = { session: card({ remoteVisible: false }) as BrainSession | null };
    const { d, sent } = deps(state);
    const brain = createSessionBrain(d, TARGET);
    expect((await brain.ask(say('hi'), { isLocal: false, request: 'hi', composeFor }).catch((e) => e)).code).toBe('not_shared');
    state.session = card({ status: 'ended' });
    const ended = await brain.ask(say('hi'), { isLocal: true, request: 'hi', composeFor }).catch((e) => e);
    expect(ended.code).toBe('not_running');
    expect(ended.spoken).toMatch(/^KTS is not running/);
    expect(sent).toHaveLength(0);
  });
});

// Dec 15 2026: a new idea's routes (ideaRoute.ts), when the call has them.
describe('a session call with idea routes', () => {
  const withIdea = (state: { session: BrainSession | null }) => {
    const base = deps(state);
    const idea = vi.fn(async (route: { kind: string }, rows: readonly CallRow[]) => ({ said: `routed ${route.kind}: ${wordsOf(rows)}`, done: true }));
    return { ...base, idea, d: { ...base.d, idea } as SessionBrainDeps };
  };

  it('a busy session lists the routes, and the reply sends the kept request there', async () => {
    const state = { session: card({ status: 'working' }) };
    const { d, sent, idea } = withIdea(state);
    const brain = createSessionBrain(d, TARGET);
    const busy = await brain.ask(say('add dark mode'), { isLocal: false, request: 'add dark mode', composeFor }).catch((e) => e);
    expect(busy.spoken).toMatch(/"queue it".*Queue panel.*"send it"/);
    expect(busy.spoken).not.toMatch(/after|interrupt|new session/);
    expect(await brain.ask(say('queue it'), { isLocal: false, request: 'Queue it.', composeFor })).toBe('routed queue: add dark mode');
    expect(idea).toHaveBeenCalledWith({ kind: 'queue' }, [{ id: 'row1', text: 'add dark mode', files: [] }], 's-kts', false);
    expect(sent).toHaveLength(0);
  });

  it('"after" and "interrupt" still type it into the session', async () => {
    const state = { session: card({ status: 'working' }) };
    const { d, sent, idea } = withIdea(state);
    const brain = createSessionBrain(d, TARGET);
    await brain.ask(say('check the logs'), { isLocal: true, request: 'check the logs', composeFor }).catch(() => {});
    await brain.ask(say('after'), { isLocal: true, request: 'after', composeFor });
    expect(sent[0].text).toContain('check the logs');
    expect(idea).not.toHaveBeenCalled();
  });

  it('a route said first goes there whatever the session is doing; a route word mid-sentence does not', async () => {
    const state = { session: card({ status: 'waiting' }) };
    const { d, sent, idea } = withIdea(state);
    const brain = createSessionBrain(d, TARGET);
    expect(await brain.ask(say('x'), { isLocal: true, request: 'Send to website, update the footer.', composeFor })).toBe('routed send-to: update the footer.');
    expect(idea.mock.calls[0][0]).toEqual({ kind: 'send-to', target: 'website' });
    await brain.ask(say('note it down that the build failed'), { isLocal: true, request: 'note it down that the build failed', composeFor });
    expect(idea).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
  });
});

// Dec 27 2026: today's call. The words that mattered were replaced by the answers about them.
describe('words kept while the session is busy', () => {
  const setup = (status = 'working') => {
    const state: { session: BrainSession | null } = { session: card({ status }) };
    const base = deps(state);
    const idea = vi.fn(async (route: { kind: string }, rows: readonly CallRow[]) => ({ said: `routed ${route.kind}: ${wordsOf(rows)}`, done: true }));
    const named = (name: string) => 'the website'.includes(name);
    const brain = createSessionBrain({ ...base.d, idea, named } as SessionBrainDeps, TARGET);
    const accepted: string[] = [];
    const tell = (request: string) => brain.ask(say(request), {
      isLocal: true, request, composeFor, onAccepted: (s) => accepted.push(s),
    }).catch((e: BrainError) => e.spoken);
    return { state, ...base, idea, brain, tell, accepted };
  };

  it('"Queue it. Queue it.Queue it." queues what it is about', async () => {
    const t = setup();
    await t.tell('Optimize the setting tab');
    expect(t.brain.waiting()).toBe('Optimize the setting tab');
    expect(await t.tell('and move the ringtone')).toMatch(/^Kept\. 2 things are waiting/);
    expect(await t.tell('Queue it. Queue it.Queue it.')).toBe('routed queue: Optimize the setting tab. and move the ringtone');
    expect(t.brain.waiting()).toBe('');
  });

  it('"send it to", then "the current feature that we are calling in", sends it here when the session finishes', async () => {
    const t = setup();
    await t.tell('Optimize the setting tab');
    expect(await t.tell('Send it to, send it to, okay?')).toMatch(/^Which session\?.*still have/);
    expect(await t.tell('The current feature that we are calling in.')).toBe('All 12 tests pass.');
    expect(t.accepted).toEqual(['I am sending that to KTS. It gets to it after what it is doing now.']);
    expect(t.sent[0].text).toContain('Optimize the setting tab');
    expect(t.idea).not.toHaveBeenCalled();
  });

  it('keeps the words when a route went nowhere; "cancel that" drops them', async () => {
    const t = setup();
    t.idea.mockResolvedValueOnce({ said: "I can't find a session called web. Nothing was sent.", done: false });
    await t.tell('Optimize the setting tab');
    expect(await t.tell('send it to web')).toMatch(/can't find.*still have/);
    expect(t.brain.waiting()).toBe('Optimize the setting tab');
    expect(await t.tell('Cancel that.')).toMatch(/^Dropped/);
    expect(t.brain.waiting()).toBe('');
    expect(t.sent).toHaveLength(0);
  });

  it('a question on the screen keeps the words, and nothing is typed until it is answered', async () => {
    const t = setup('approval');
    expect(await t.tell('Optimize the setting tab')).toMatch(/say "send it"/);
    expect(await t.tell('send it')).toMatch(/question on the screen/);
    expect(t.sent).toHaveLength(0);
    t.state.session = card();
    expect(await t.tell('send it')).toBe('All 12 tests pass.');
    expect(t.sent[0].text).toContain('Optimize the setting tab');
  });

  it('answers "busy" at once while its own question is with the session, and "interrupt" gives that one up', async () => {
    const t = setup('waiting');
    (t.d.submit as ReturnType<typeof vi.fn>).mockImplementationOnce(async (req: PromptRequest) => { t.sent.push(req); return { outcome: 'submitted', typed: true }; });
    const first = t.tell('run the tests');
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    expect(await t.tell('look at the build')).toMatch(/KTS is still working/);
    expect(await t.tell('interrupt')).toBe('All 12 tests pass.');
    expect(t.sent[1]).toMatchObject({ mode: 'interrupt' });
    expect(t.sent[1].text).toContain('look at the build');
    expect(await first).toMatch(/call ended/);
  });

  it('"after" waits behind its own question, and shows as not sent until then', async () => {
    const t = setup('waiting');
    (t.d.submit as ReturnType<typeof vi.fn>).mockImplementationOnce(async (req: PromptRequest) => { t.sent.push(req); return { outcome: 'submitted', typed: true }; });
    void t.tell('run the tests');
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    await t.tell('look at the build');
    void t.tell('after');
    await vi.waitFor(() => expect(t.accepted).toHaveLength(1));
    expect(t.sent).toHaveLength(1);
    expect(t.brain.waiting()).toBe('look at the build');
  });

  // Dec 27 2026 (second review): the ways words still got lost, doubled or sent to the wrong place.
  it('keeps words the terminal did not take, and says so when they may be typed already', async () => {
    const t = setup('waiting');
    const submit = t.d.submit as ReturnType<typeof vi.fn>;
    submit.mockResolvedValueOnce({ outcome: 'stopped', typed: false });
    expect(await t.tell('Optimize the setting tab')).toMatch(/did not take that.*I kept what you said/);
    expect(t.brain.waiting()).toBe('Optimize the setting tab');
    submit.mockResolvedValueOnce({ outcome: 'stopped', typed: false });
    await t.tell('send it');
    expect(t.brain.waiting()).toBe('Optimize the setting tab');
    submit.mockResolvedValueOnce({ outcome: 'gave-up', typed: true });
    expect(await t.tell('send it')).toMatch(/in KTS's input box/);
    expect(t.brain.waiting()).toBe('');
  });

  it('places words once, however often it is told to, and keeps what is said meanwhile apart', async () => {
    const t = setup();
    let go = (): void => {};
    t.idea.mockImplementationOnce((route: { kind: string }, rows: readonly CallRow[]) => new Promise((resolve) => { go = () => resolve({ said: `routed ${route.kind}: ${wordsOf(rows)}`, done: true }); }));
    await t.tell('fix the footer');
    const placed = t.tell('send it to the website session');
    expect(t.brain.waiting()).toBe('fix the footer');
    expect(await t.tell('send it to the website session')).toMatch(/passing that on now/);
    expect(await t.tell('cancel that')).toMatch(/already on its way/);
    await t.tell('and check the build');
    go();
    expect(await placed).toBe('routed send-to: fix the footer');
    expect(t.brain.waiting()).toBe('and check the build');
    expect(t.idea).toHaveBeenCalledTimes(1);
  });

  it('"which session?" takes a name or "this one"; anything else is more words, never a place', async () => {
    const t = setup();
    await t.tell('fix the footer');
    await t.tell('send it to');
    expect(await t.tell('Also make this button blue')).toMatch(/^Kept\. 2 things are waiting/);
    expect(t.sent).toHaveLength(0);
    await t.tell('send it to');
    expect(await t.tell('No, not this one, the website')).toBe('routed send-to: fix the footer. Also make this button blue');
    expect(t.idea.mock.calls[0][0]).toEqual({ kind: 'send-to', target: 'website' });
  });

  it('an answer with nothing kept is not a prompt: done already, or nothing waits', async () => {
    const t = setup();
    expect(await t.tell('Cancel that.')).toMatch(/Nothing you said is waiting/);
    await t.tell('fix the footer');
    await t.tell('queue it');
    t.state.session = card();
    expect(await t.tell('Queue it.')).toBe('That is already done.');
    expect(t.brain.waiting()).toBe('');
    expect(t.sent).toHaveLength(0);
    // The session asked something, and this is the answer to it.
    expect(await t.tell('Cancel that.')).toBe('All 12 tests pass.');
  });

  it('a request and its answer in one breath, and a first-said route that failed, both keep the words', async () => {
    const t = setup();
    expect(await t.tell('Fix the footer\nQueue it')).toBe('routed queue: Fix the footer');
    t.idea.mockResolvedValueOnce({ said: "I can't find a session called web. Nothing was sent.", done: false });
    await t.tell('Send to web, update the header');
    expect(t.brain.waiting()).toBe('update the header');
  });

  it('keeps the words while the session is gone for a moment', async () => {
    const t = setup();
    await t.tell('fix the footer');
    t.state.session = null;
    expect(await t.tell('after')).toMatch(/not running.*I kept what you said/);
    t.state.session = card();
    expect(await t.tell('send it')).toBe('All 12 tests pass.');
    expect(t.sent[0].text).toContain('fix the footer');
  });

  it('"interrupt" takes along what waited behind a question', async () => {
    const t = setup('waiting');
    (t.d.submit as ReturnType<typeof vi.fn>).mockImplementationOnce(async (req: PromptRequest) => { t.sent.push(req); return { outcome: 'submitted', typed: true }; });
    void t.tell('run the tests');
    await vi.waitFor(() => expect(t.sent).toHaveLength(1));
    await t.tell('look at the build');
    void t.tell('after');
    expect(await t.tell('interrupt')).toBe('All 12 tests pass.');
    expect(t.sent.map((r) => r.mode)).toEqual(['now', 'interrupt']);
    expect(t.sent[1].text).toContain('look at the build');
    expect(t.brain.waiting()).toBe('');
  });

  it('a request that ends like an answer is kept whole', async () => {
    const t = setup();
    for (const said of ["Write the email. Don't send it.", 'Format the report. Send it to the website.']) await t.tell(said);
    expect(t.brain.waiting()).toBe("Write the email. Don't send it. Format the report. Send it to the website.");
    expect(t.idea).not.toHaveBeenCalled();
  });

  it('"interrupt" keeps an earlier request that turns out not taken', async () => {
    const t = setup('waiting');
    let refuse = (): void => {};
    (t.d.submit as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((resolve) => { refuse = () => resolve({ outcome: 'stopped', typed: false }); }));
    void t.tell('run the tests');
    await vi.waitFor(() => expect(t.d.submit).toHaveBeenCalledTimes(1));
    await t.tell('check the build');
    const answer = t.tell('interrupt');
    refuse();
    expect(await answer).toBe('All 12 tests pass.');
    expect(t.brain.waiting()).toBe('run the tests');
    expect(t.accepted.join()).toMatch(/I kept it/);
  });

  describe('sent behind a running turn', () => {
    const behind = async () => {
      const state = { session: card({ status: 'working' }) };
      const listeners = new Set<(s: HookSignal) => void>();
      let entries: BrainEntry[] = [];
      const sent: PromptRequest[] = [];
      const reads = vi.fn(async () => entries);
      const brain = createSessionBrain({
        session: () => state.session, readEntries: reads, sleep: async () => {},
        onTerminalHook: (_t, l) => { listeners.add(l); return () => listeners.delete(l); },
        submit: async (req) => { sent.push(req); entries = [...entries, { kind: 'user', text: req.text }]; return { outcome: 'submitted', typed: true }; },
        idea: async () => ({ said: '', done: true }),
      }, TARGET);
      const tell = (request: string) => brain.ask(say(request), { isLocal: true, request, composeFor: (w, tag, files) => { typed.push(files.map((f) => f.name)); return composeFor(w, tag); }, takeFiles: () => added.splice(0) });
      const typed: string[][] = [];
      const added: CallAttachment[] = [{ id: 'att1', kind: 'photo', name: 'a.png', path: '/tmp/a.png' }];
      const to = (status: string): void => { state.session = card({ status }); };
      const stop = (): void => { to('waiting'); for (const l of [...listeners]) l({ event: 'Stop', sessionId: 's-kts', terminalId: 'term-9', status: 'waiting' } as HookSignal); };
      await tell('fix the footer').catch(() => {});
      const answer = tell('after');
      await vi.waitFor(() => expect(entries).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 0));
      return { answer, typed, tell, to, stop, sent, listeners, reads, says: (text: string) => { entries = [...entries, { kind: 'assistant', text }]; } };
    };

    it.each(['working', 'approval'])('neither the running turn\'s end nor an opening remark is the answer (%s)', async (status) => {
      const t = await behind();
      t.stop();
      t.to(status);
      t.says('I will look at the footer first.');
      await new Promise((r) => setTimeout(r, 5));
      t.says('Footer fixed.');
      t.stop();
      await expect(t.answer).resolves.toBe('Footer fixed.');
      expect(t.listeners.size).toBe(0);
    });

    it('a turn that ends before the prompt is taken leaves the next one to the question', async () => {
      const state = { session: card({ status: 'working' }) };
      let hook: (s: HookSignal) => void = () => {};
      const stop = (): void => hook({ event: 'Stop', sessionId: 's-kts', terminalId: 'term-9', status: 'waiting' } as HookSignal);
      const taken: string[] = [];
      const brain = createBrain({
        centrals: () => [], preferredCentralId: () => null, sessionOfCentral: () => null, sleep: async () => {},
        onTerminalHook: (_t, l) => { hook = l; return () => {}; },
        readEntries: async () => [{ kind: 'user', text: sentText }, { kind: 'assistant', text: 'Done.' }],
        submit: async (req) => { sentText = req.text; stop(); return { outcome: 'submitted', typed: true }; },
      } as unknown as BrainDeps, { find: () => ({ centralId: '', session: state.session }) });
      let sentText = '';
      const answer = brain.ask(say('fix the footer'), { isLocal: true, onTaken: (s) => taken.push(s) });
      await new Promise((r) => setTimeout(r, 0));
      state.session = card();
      stop();
      await expect(answer).resolves.toBe('Done.');
      expect(taken).toEqual(['started']);
    });

    it('a second one waits out the first one\'s turn and says its own answer', async () => {
      const t = await behind();
      await t.tell('and check the build').catch(() => {});
      const second = t.tell('send it');
      await vi.waitFor(() => expect(t.sent).toHaveLength(2));
      const settle = () => new Promise((r) => setTimeout(r, 5));
      await settle();
      t.stop(); // the turn that was running
      t.to('working'); // the footer's turn
      await settle();
      t.stop();
      t.to('working'); // the build's turn
      await settle();
      t.says('The build is green.');
      t.stop();
      await expect(second).resolves.toBe('The build is green.');
      await t.answer.catch(() => {});
    });

    it('"interrupt" takes along what the CLI had only queued', async () => {
      const t = await behind();
      t.answer.catch(() => {});
      await t.tell('and check the build').catch(() => {});
      const answer = t.tell('interrupt');
      await vi.waitFor(() => expect(t.sent).toHaveLength(2));
      expect(t.sent[1].text).toContain('fix the footer [a.png]. and check the build');
      // Its photo goes along too.
      expect(t.typed).toEqual([['a.png'], ['a.png']]);
      await new Promise((r) => setTimeout(r, 0));
      t.says('Both done.');
      t.stop();
      await expect(answer).resolves.toBe('Both done.');
    });
  });
});

// Jan 2 2027: each thing said is a row of its own, and a button does what the voice does.
describe('the rows of a busy call', () => {
  const photo: CallAttachment = { id: 'att1', kind: 'photo', name: 'shot.png', path: '/tmp/q/queue-img-1-a.png' };
  const setup = (status = 'working') => {
    const state: { session: BrainSession | null } = { session: card({ status }) };
    const base = deps(state);
    const placed: { kind: string; rows: readonly CallRow[] }[] = [];
    let done = true;
    const idea = vi.fn(async (route: { kind: string }, rows: readonly CallRow[]) => { placed.push({ kind: route.kind, rows }); return { said: `routed ${route.kind}.`, done }; });
    const brain = createSessionBrain({ ...base.d, idea } as SessionBrainDeps, TARGET);
    let added: CallAttachment[] = [];
    const back = vi.fn();
    const typed: { words: string; files: readonly CallAttachment[] }[] = [];
    const opts = {
      isLocal: true, composeFor: (words: string, tag: string, files: readonly CallAttachment[]) => { typed.push({ words, files }); return composeFor(words, tag); },
      takeFiles: () => { const all = added; added = []; return all; }, putBackFiles: back,
    };
    const tell = (request: string) => brain.ask(say(request), { ...opts, request }).catch((e: BrainError) => e.spoken);
    return { state, ...base, brain, tell, opts, placed, typed, back, add: () => { added = [photo]; }, fail: () => { done = false; } };
  };

  it('keeps one row for each thing said, a picture with the words it came with', async () => {
    const t = setup();
    await t.tell('Rename follows the call');
    t.add();
    await t.tell('Make the button blue');
    await t.tell('Add a dark mode');
    expect(t.brain.rows().map((r) => [r.text, r.files.length, r.sending])).toEqual([
      ['Rename follows the call', 0, false], ['Make the button blue', 1, false], ['Add a dark mode', 0, false],
    ]);
  });

  it('edits, deletes and reorders; a row that is gone refuses', async () => {
    const t = setup();
    for (const x of ['one', 'two', 'three']) await t.tell(x);
    const [a, b, c] = t.brain.rows().map((r) => r.id);
    expect(t.brain.edit(b, '  two, in blue ')).toBe(true);
    expect(t.brain.edit(b, '  ')).toBe(false);
    t.brain.reorder([c, a]);
    expect(t.brain.remove(a)?.text).toBe('one');
    expect(t.brain.remove(a)).toBeNull();
    expect(t.brain.rows().map((r) => r.text)).toEqual(['three', 'two, in blue']);
    expect(t.brain.waiting()).toBe('three. two, in blue');
  });

  it('Queue all hands over every row in order; one the queue refuses stays', async () => {
    const t = setup();
    await t.tell('one');
    await t.tell('two');
    t.add(); // pasted after the last words, before the button
    expect(t.brain.refusal('queue', true)).toBeNull();
    expect(await t.brain.sendRows('queue', t.opts)).toBe('routed queue.');
    expect(t.placed[0].rows.map((r) => [r.text, r.files.length])).toEqual([['one', 0], ['two', 1]]);
    expect(t.brain.rows()).toEqual([]);
    await t.tell('three');
    t.fail();
    expect(await t.brain.sendRows('queue', t.opts)).toMatch(/still have/);
    expect(t.brain.rows().map((r) => r.text)).toEqual(['three']);
  });

  it('Send now types them all as one message, each picture named at its own words', async () => {
    const t = setup();
    t.add();
    await t.tell('Make this blue.');
    await t.tell('Add a dark mode');
    await expect(t.brain.sendRows('session', t.opts)).resolves.toBe('All 12 tests pass.');
    expect(t.sent).toHaveLength(1);
    expect(t.typed[0]).toEqual({ words: 'Make this blue [queue-img-1-a.png]. Add a dark mode', files: [photo] });
  });

  it('a button says why it can not: a dialog, a session gone, nothing there', async () => {
    const t = setup('approval');
    expect(t.brain.refusal('session', true)).toBe('Nothing is waiting.');
    await t.tell('one');
    expect(t.brain.refusal('session', true)).toMatch(/question on the screen/);
    expect(t.brain.refusal('queue', true)).toBeNull();
    t.state.session = card({ status: 'working', remoteVisible: false });
    expect(t.brain.refusal('queue', false)).toMatch(/no longer shared/);
    await expect(t.brain.sendRows('queue', { ...t.opts, isLocal: false })).rejects.toBeInstanceOf(BrainError);
    t.state.session = null;
    expect(t.brain.refusal('queue', true)).toMatch(/not running/);
    expect(t.brain.rows()).toHaveLength(1);
  });

  it('answers questions about the queue itself, and keeps none of them', async () => {
    const t = setup();
    await t.tell('one');
    expect(await t.tell('Have you queued it?')).toMatch(/^Not yet\. One thing is waiting/);
    expect(await t.tell('Where is the conversation queue here? Is any visualization?')).toMatch(/Queue panel on its session page/);
    expect(t.brain.rows()).toHaveLength(1);
    await t.tell('queue it paste queue it paste');
    expect(t.placed.map((p) => p.kind)).toEqual(['queue']);
    expect(await t.tell('Have you queued it?')).toBe('Yes. routed queue.');
    expect(t.sent).toHaveLength(0);
  });

  it('a free session gets the same question as a prompt', async () => {
    const t = setup('waiting');
    expect(await t.tell('Where is the queue?')).toBe('All 12 tests pass.');
  });

  it('a question with a request after it keeps the request, and one long after is for the session', async () => {
    const t = setup();
    await t.tell('Did you send it? Can you run the tests?');
    expect(t.brain.rows().map((r) => r.text)).toEqual(['Did you send it? Can you run the tests?']);
    await t.tell('queue it');
    t.state.session = card();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 61_000);
      expect(await t.tell('Did you send it?')).toBe('All 12 tests pass.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slow upload goes to the words it was added for, a later one to the last thing said', async () => {
    const t = setup();
    const since = t.brain.said();
    await t.tell('look at this');
    await t.tell('fix the footer');
    expect(t.brain.addTo(since, photo)).toBe(true);
    expect(t.brain.addTo(t.brain.said(), photo)).toBe(false);
    const [a, b] = t.brain.rows().map((r) => r.id);
    t.brain.reorder([b, a]);
    t.add();
    await t.brain.sendRows('queue', t.opts);
    expect(t.placed[0].rows.map((r) => [r.text, r.files.length])).toEqual([['fix the footer', 1], ['look at this', 1]]);
  });

  it('rows come back in the order they were said, however many sends fail', () => {
    const r = (n: number): CallRow => ({ id: `row${n}`, text: String(n), files: [] });
    const back = [r(1), r(2), r(3)].reduce((held, one) => putBackRows(held, [one]), [r(4)] as readonly CallRow[]);
    expect(back.map((x) => x.text)).toEqual(['1', '2', '3', '4']);
  });

  it('a row holds no keys to press, and too much for one message stays', async () => {
    const t = setup();
    await t.tell('one');
    const [id] = t.brain.rows().map((r) => r.id);
    t.brain.edit(id, 'a\u001b[Z\u0003b\rc');
    expect(t.brain.rows()[0].text).toBe('a [Z b c');
    for (let i = 0; i < 6; i += 1) await t.tell(`${i} ${'word '.repeat(900)}`);
    expect(t.brain.refusal('session', true)).toMatch(/too long for one message/);
    expect(await t.tell('send it')).toMatch(/too long for one message/);
    expect(t.brain.rows()).toHaveLength(7);
    expect(t.brain.refusal('queue', true)).toBeNull();
  });

  it('a session unshared while the prompt waits is not typed into, and its end is not told', async () => {
    const t = setup();
    await t.tell('one');
    await t.brain.sendRows('session', { ...t.opts, isLocal: false });
    expect(t.sent[0].mayDrive?.('s-kts')).toBe(true);
    t.state.session = card({ status: 'ended', remoteVisible: false });
    expect(t.sent[0].mayDrive?.('s-kts')).toBe(false);
    expect(t.brain.refusal('queue', false)).toMatch(/no longer shared/);
  });

  it('a note holds no files, so they wait for the next words', async () => {
    const t = setup();
    t.add();
    await t.tell('rename the flag');
    await t.tell('note it');
    expect(t.back).toHaveBeenCalledWith([photo]);
  });
});

describe('followTarget', () => {
  it('names the called session by its id now, and by the old one while nothing newer is known', () => {
    const ids = new Map<string, string>();
    const target = followTarget({ sessionId: 'term-1', title: 'YTB' }, (id) => ids.get(id) ?? null);
    expect(target).toMatchObject({ sessionId: 'term-1', title: 'YTB' });
    ids.set('term-1', 'codex-uuid');
    expect(target.sessionId).toBe('codex-uuid');
    expect(JSON.parse(JSON.stringify(target))).toEqual({ title: 'YTB', sessionId: 'codex-uuid' });
  });

  it('never goes back to an id it left: not when that one is a session again, nor when its trail is gone', () => {
    let resolve = (id: string): string | null => (id === 'a' ? 'b' : id);
    const target = followTarget({ sessionId: 'a', title: 'YTB' }, (id) => resolve(id));
    expect(target.sessionId).toBe('b');
    resolve = (id) => id; // `claude --resume a` in another terminal: 'a' is a card of its own now
    expect(target.sessionId).toBe('b');
    resolve = () => null; // closed: nothing is known of either
    expect(target.sessionId).toBe('b');
  });
});
