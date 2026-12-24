// peerAskWatch.test.ts — Peer Control R2 (Dec 10 2026): a voice call hears a remote answer that came after its central
// stopped waiting, once, and never one the central already reported.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASK_WATCH_GIVE_UP_MS, ASK_WATCH_GRACE_MS, markAskReported, noteAsk, resetAskWatch, watchAsks, type AskOutcome } from '../server/peers/askWatch.js';
import type { PeerAccess } from '../server/peers/peerAccess.js';

const access: PeerAccess = {
  list: () => [{ id: 'rec-mini', name: 'macmini', status: 'active', origin: 'link', lastSeenAt: 1 }],
  selfName: () => 'Pro',
  session: async () => ({ ok: false, state: 'error', message: 'unused' }),
};
let clock = 0;
let state = 'delivered';
const get = vi.fn(async () => ({ ok: true as const, data: { state } }));
const heard: AskOutcome[] = [];
let stop: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  resetAskWatch();
  clock = 1_000;
  state = 'delivered';
  heard.length = 0;
  get.mockClear();
  stop = watchAsks('voice', 0, (o) => heard.push(o), { access: () => access, get, now: () => clock, pollMs: 1_000 });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

const ask = (key: string, central = 'voice') => noteAsk({ centralId: central, peerId: 'rec-mini', computer: 'macmini', key, sessionTitle: 'Build', at: clock });

describe('watchAsks', () => {
  it('leaves a fresh ask to the central\'s own wait, then reports it once when answered', async () => {
    ask('ask-aaaaaaaa');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(get).not.toHaveBeenCalled();
    clock += ASK_WATCH_GRACE_MS;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(heard).toEqual([]);
    state = 'answered';
    await vi.advanceTimersByTimeAsync(2_000);
    expect(heard).toEqual([{ computer: 'macmini', sessionTitle: 'Build', key: 'ask-aaaaaaaa', state: 'answered' }]);
  });

  it('skips asks the central already reported, and other centrals\' asks', async () => {
    ask('ask-bbbbbbbb');
    ask('ask-cccccccc', 'other');
    markAskReported('rec-mini', 'ask-bbbbbbbb');
    clock += ASK_WATCH_GRACE_MS;
    state = 'answered';
    await vi.advanceTimersByTimeAsync(2_000);
    expect(heard).toEqual([]);
    expect(get).not.toHaveBeenCalled();
  });

  it('gives up after 10 minutes with no answer', async () => {
    ask('ask-dddddddd');
    clock += ASK_WATCH_GIVE_UP_MS;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(heard.map((h) => h.state)).toEqual(['no-answer']);
  });

  // Dec 24 2026: with several calls on one Voice central, each hears only the asks made during its own questions.
  it('leaves an ask the watcher does not accept to the call it belongs to', async () => {
    stop();
    const mine: AskOutcome[] = [];
    const theirs: AskOutcome[] = [];
    const stopMine = watchAsks('voice', 0, (o) => mine.push(o), { access: () => access, get, now: () => clock, pollMs: 1_000, accept: (at) => at < 2_000 });
    const stopTheirs = watchAsks('voice', 0, (o) => theirs.push(o), { access: () => access, get, now: () => clock, pollMs: 1_000, accept: (at) => at >= 2_000 });
    clock = 1_500;
    ask('ask-mine0000');
    clock = 2_500;
    ask('ask-theirs00');
    clock += ASK_WATCH_GRACE_MS;
    state = 'answered';
    await vi.advanceTimersByTimeAsync(2_000);
    stopMine();
    stopTheirs();
    expect(mine.map((o) => o.key)).toEqual(['ask-mine0000']);
    expect(theirs.map((o) => o.key)).toEqual(['ask-theirs00']);
  });
});
