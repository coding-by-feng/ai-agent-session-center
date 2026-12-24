/** Asking the Mac to send one queue item (Dec 24 2026): what goes to the route, and what this window does with its answer. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askMacToSend, refusalWords, sendQueuedNow, sendWords, SEND_ANSWER_TIMEOUT_MS, type SendRefusal } from './queueSend';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';

/** Each test has its own session: the store keeps a record per session of what the Mac holds. */
let S = '';
let sessions = 0;
const mk = (id: number, over: Partial<QueueItem> = {}): QueueItem => ({ id, sessionId: S, text: `Prompt #${id}`, position: id - 1, createdAt: id, ...over });
const SEND = { id: 'send-1', state: 'sending' as const, at: 5 };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const change = (itemId: number, updatedAt: number, send: unknown = SEND) => ({ sessionId: S, itemId, send, updatedAt, prevUpdatedAt: updatedAt - 1 });

let asked: Array<{ url: string; body: Record<string, unknown> }>;
let answer: () => Response | Promise<Response>;
/** What GET /queue holds. */
let onMac: { items: QueueItem[]; updatedAt: number };
let version = 100;

const store = () => useQueueStore.getState();
const list = () => store().queues.get(S) ?? [];
/** The Mac holds this list, and this window knows it. */
const held = (items: QueueItem[]): number => {
  version += 100;
  onMac = { items, updatedAt: version };
  store().applyRemoteQueue(S, items, null, null, version);
  return version;
};

beforeEach(() => {
  S = `s${++sessions}`;
  asked = [];
  answer = () => json({ success: true, data: { change: change(1, version + 1) } }, 202);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/send')) {
      asked.push({ url, body: JSON.parse(String(init?.body)) });
      return answer();
    }
    if (init?.method === 'PUT') return json({ ok: true, updatedAt: ++version });
    return json({ sessionId: S, automation: null, ...onMac });
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('askMacToSend', () => {
  it('names the item and the version of the list it is in, and shows the Mac’s mark', async () => {
    const v = held([mk(1), mk(2)]);
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'sending', sendId: 'send-1' });
    expect(asked).toEqual([{ url: `/api/sessions/${S}/queue/items/1/send`, body: { enter: true, baseUpdatedAt: v } }]);
    expect(list().map((i) => i.send?.state)).toEqual(['sending', undefined]);
  });

  it('says when the person only wants it typed, and that they said the agent is ready', async () => {
    held([mk(1)]);
    await askMacToSend(S, 1, { enter: false, released: true });
    expect(asked[0].body).toMatchObject({ enter: false, released: true });
  });

  it('saves what this window changed first: the Mac sends from its own copy', async () => {
    held([mk(1)]);
    store().add(S, mk(2));
    await askMacToSend(S, 2, { enter: true });
    const saves = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(saves).toHaveLength(1);
    expect(asked[0].body.baseUpdatedAt).toBe(version);
  });

  it('hands the item over when the list is too large to save', async () => {
    held([mk(1)]);
    const item = mk(2, { images: [{ name: 'a.png', dataUrl: 'data:,' }], send: { id: 'old', state: 'not-taken', at: 1 } });
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (!String(url).endsWith('/send')) return json({ error: 'too large' }, 400);
      asked.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return answer();
    });
    answer = () => json({ success: true, data: { change: change(2, version + 1) } }, 202);
    store().add(S, item);
    expect(await askMacToSend(S, 2, { enter: true })).toMatchObject({ state: 'sending' });
    expect(asked[0].body).toEqual({ enter: true, item: { ...item, send: undefined } });
    expect(list()[1].send).toEqual(SEND);
    // The Mac has seen the agent take it already: it goes here too.
    answer = () => json({ success: false, code: 'item_gone' }, 404);
    expect(await askMacToSend(S, 2, { enter: true })).toEqual({ state: 'changed' });
    expect(list().map((i) => i.id)).toEqual([1]);
  });

  it('asks nothing for an item that left, or picked from a list that changed while it was saved', async () => {
    held([mk(1)]);
    expect(await askMacToSend(S, 9, { enter: true })).toEqual({ state: 'changed' });
    expect(await askMacToSend(S, 1, { enter: true, pickedFrom: [mk(1)] })).toEqual({ state: 'changed' });
    expect(asked).toEqual([]);
    expect(await askMacToSend(S, 1, { enter: true, pickedFrom: list() })).toMatchObject({ state: 'sending' });
  });

  it('takes over the Mac’s list when this window’s was out of date', async () => {
    held([mk(1), mk(2)]);
    answer = () => json({ success: false, code: 'stale', queue: { items: [mk(2)], automation: null, updatedAt: version + 5 } }, 409);
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'changed' });
    expect(list().map((i) => i.id)).toEqual([2]);
  });

  it('follows a session that takes another id meanwhile', async () => {
    held([mk(1), mk(2)]);
    const NOW = `${S}-now`;
    // The Mac's list says the agent took prompt 1; before it arrives, this window hears the new id.
    answer = () => {
      store().migrateSession(S, NOW);
      return json({ code: 'stale', queue: { items: [mk(2)], automation: null, updatedAt: version + 5 } }, 409);
    };
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'changed' });
    expect(store().queues.has(S)).toBe(false);
    expect(store().queues.get(NOW)?.map((i) => i.id)).toEqual([2]);
  });

  it('and saves what is left to save under that id', async () => {
    held([mk(1)]);
    const NOW = `${S}-now`;
    store().add(S, mk(2));
    answer = () => json({ success: true, data: { change: { ...change(2, version + 1), sessionId: NOW } } }, 202);
    let first = true;
    const puts: string[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/send')) {
        asked.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return answer();
      }
      puts.push(String(url));
      if (first) {
        first = false;
        store().migrateSession(S, NOW);
        store().add(NOW, mk(3));
      }
      return json({ ok: true, updatedAt: ++version });
    });
    await askMacToSend(S, 2, { enter: true });
    expect(puts).toEqual([`/api/sessions/${S}/queue`, `/api/sessions/${NOW}/queue`]);
    expect(asked.map((a) => a.url)).toEqual([`/api/sessions/${NOW}/queue/items/2/send`]);
    expect(asked[0].body.baseUpdatedAt).toBe(version);
  });

  it('reads the queue again when the item has gone, or had nothing in it to type', async () => {
    held([mk(1), mk(2)]);
    onMac = { items: [mk(2)], updatedAt: version + 5 };
    answer = () => json({ success: false, code: 'item_gone' }, 404);
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'changed' });
    expect(list().map((i) => i.id)).toEqual([2]);

    held([mk(1), mk(2)]);
    onMac = { items: [mk(2)], updatedAt: version + 5 };
    answer = () => json({ success: true, data: { change: change(1, version + 5, null) } }, 202);
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'passed' });
    expect(list().map((i) => i.id)).toEqual([2]);
  });

  it('a photo that couldn’t be saved: the item says so', async () => {
    held([mk(1)]);
    const send = { id: 'x', state: 'photo', at: 1 };
    answer = () => json({ success: false, code: 'photo', change: change(1, version + 1, send) }, 409);
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'refused', why: 'photo' });
    expect(list()[0].send).toEqual(send);
  });

  it.each([
    [409, { code: 'awaiting_answer' }, 'question'],
    [409, { code: 'AGENT_NOT_RUNNING' }, 'no-agent'],
    [409, { code: 'agent_not_ready' }, 'not-ready'],
    [409, { code: 'busy' }, 'busy'],
    [413, { code: 'too_large' }, 'too-large'],
    [413, { code: 'too_long' }, 'too-long'],
    [423, { code: 'control_held' }, 'not-recognised'],
    [429, { code: 'rate_limited' }, 'rate-limited'],
    [429, { code: 'PHONE_PROMPT_LIMIT' }, 'rate-limited'],
    [500, { error: 'x' }, 'failed'],
    [404, { error: 'Session not found' }, 'failed'],
  ])('%i %j reads "%s", in words', async (status, body, why) => {
    held([mk(1)]);
    answer = () => json(body, status);
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'refused', why });
    expect(refusalWords(why as SendRefusal)).toMatch(/^[A-Z].*[^.]$/);
    expect(list()[0]).not.toHaveProperty('send');
  });

  it('a server that doesn’t know the route is an older one', async () => {
    held([mk(1)]);
    answer = () => new Response('<pre>Cannot POST</pre>', { status: 404 });
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'refused', why: 'old-server' });
  });

  it('no answer, or none in time, is a Mac that can’t be reached', async () => {
    held([mk(1)]);
    answer = () => Promise.reject(new TypeError('Failed to fetch'));
    expect(await askMacToSend(S, 1, { enter: true })).toEqual({ state: 'refused', why: 'unreachable' });
    // A save that never comes back doesn't hold the queue for good.
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));
    store().add(S, mk(2));
    const waiting = askMacToSend(S, 2, { enter: true });
    await vi.advanceTimersByTimeAsync(SEND_ANSWER_TIMEOUT_MS + 1);
    expect(await waiting).toEqual({ state: 'refused', why: 'unreachable' });
  });
});

describe('the words', () => {
  it('name the agent when it is known', () => {
    expect(refusalWords('question', 'Claude')).toBe('Claude is asking you something. Answer it first');
    expect(refusalWords('no-agent')).toBe('The agent isn’t running in this session’s terminal');
    expect(sendWords({ state: 'sending' }, 'Claude')).toBe('Sending… waiting for Claude to take it');
    expect(sendWords({ state: 'not-taken', why: 'in-box' }, 'Claude')).toBe('Typed, but Claude hasn’t taken it');
    expect(sendWords({ state: 'not-taken' })).toBe('Typed, but the agent hasn’t taken it');
    expect(sendWords({ state: 'photo' })).toBe('A photo didn’t upload, so nothing was sent');
  });

  it('say why, where the Mac knows', () => {
    const words = (['question', 'unknown-command', 'restarted', 'terminal'] as const).map((why) => sendWords({ state: 'not-taken', why }));
    expect(new Set([...words, sendWords({ state: 'not-taken' })]).size).toBe(5);
  });
});

describe('sendQueuedNow, a person’s Send', () => {
  it('asks again when the queue had changed and the prompt is still in it', async () => {
    held([mk(1), mk(2)]);
    const first = json({ success: false, code: 'stale', queue: { items: [mk(1)], automation: null, updatedAt: version + 5 } }, 409);
    const answers = [first, json({ success: true, data: { change: change(1, version + 6) } }, 202)];
    answer = () => answers.shift()!;
    expect(await sendQueuedNow(S, 1, { enter: true, released: true })).toMatchObject({ state: 'sending' });
    expect(asked.map((a) => a.body)).toEqual([version, version + 5].map((baseUpdatedAt) => ({ enter: true, released: true, baseUpdatedAt })));
  });

  it('not when the prompt has moved on meanwhile: the person meant the step it showed', async () => {
    const chain = mk(1, { afterChain: [{ id: 7, text: 'then' }] });
    held([chain]);
    const moved = { ...chain, execState: 'after' as const, execStepIdx: 0 };
    answer = () => json({ success: false, code: 'stale', queue: { items: [moved], automation: null, updatedAt: version + 5 } }, 409);
    expect(await sendQueuedNow(S, 1, { enter: true })).toEqual({ state: 'changed' });
    expect(asked).toHaveLength(1);
  });

  it('not when the prompt has left it', async () => {
    held([mk(1), mk(2)]);
    answer = () => json({ success: false, code: 'stale', queue: { items: [mk(2)], automation: null, updatedAt: version + 5 } }, 409);
    expect(await sendQueuedNow(S, 1, { enter: true })).toEqual({ state: 'changed' });
    expect(asked).toHaveLength(1);
  });
});
