/**
 * A pretend Mac for the queue's tests (Dec 24 2026): it holds the queues a window saves, sends the item it is asked for
 * as server/queueItemSend.ts does, and tells the window how that went. The agent takes what is typed 1.2 s after the
 * ask, unless a test says otherwise.
 */
import { vi } from 'vitest';
import { advanceAfterFire, getActiveStep, isExecuting, itemType } from '@/lib/queueStep';
import { useQueueStore, type QueueItem, type QueueItemSend } from '@/stores/queueStore';

export const AGENT_TAKES_MS = 1_200;

type Refusal = { status: number; body: Record<string, unknown> };
type Ending = 'taken' | 'left' | NonNullable<QueueItemSend['why']>;

/** What the window asked the Mac to type. */
export interface Asked {
  sessionId: string;
  itemId: number;
  text: string;
  enter: boolean;
  released: boolean;
  at: number;
}

/** Neither ever repeats: the store remembers versions and sends from one test to the next. */
let version = 1_000;
let sends = 0;

/** The item once its send ended so; null when it leaves the queue. */
function afterSend(item: QueueItem, how: Ending): QueueItem | null {
  const now = Date.now();
  const rest = { ...item };
  delete rest.send;
  if (how === 'left') return rest;
  if (how === 'taken') {
    const next = advanceAfterFire(rest, now);
    return next.action === 'remove' ? null : { ...rest, ...next.patch };
  }
  const again = itemType(item) === 'loop' && !isExecuting(item);
  const send: QueueItemSend = { id: item.send!.id, state: 'not-taken', at: now, why: how };
  return { ...rest, forceStart: undefined, send, ...(again ? { nextFireAt: now + (item.intervalMs ?? 60_000) } : {}) };
}

export function createFakeMac() {
  const rows = new Map<string, { items: QueueItem[]; updatedAt: number }>();
  const asked: Asked[] = [];
  const prompts: { sessionId: string; text: string }[] = [];
  const answer = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
  const sending = (): QueueItemSend => ({ id: `send-${++sends}`, state: 'sending', at: Date.now() });

  const mac = {
    /** What it was asked to type, in order. */
    asked,
    /** What auto-resume sent, by the prompt route. */
    prompts,
    /** False: what is typed stays `sending` until the test ends it. */
    agentTakes: true,
    /** How long its answer to an ask is on its way. */
    answerAfter: 0,
    /** How it refuses every item, or every prompt, while set. */
    refusal: null as Refusal | null,
    promptRefusal: null as Refusal | null,
    /** How often a window read a queue. */
    reads: 0,
    typed: () => asked.map((a) => a.text),

    /** The queue is this now. `by`: the window that saved it; none for the Mac's own word. */
    change(sessionId: string, items: QueueItem[], by: string | null = null) {
      rows.set(sessionId, { items, updatedAt: ++version });
      useQueueStore.getState().applyRemoteQueue(sessionId, items, null, by, version);
    },
    /** The queue changed there, and this window hasn't heard. */
    changeUnheard(sessionId: string, items: QueueItem[]) {
      rows.set(sessionId, { items, updatedAt: ++version });
    },
    /** A person's Send, from a window or phone that isn't this one. */
    personSends(sessionId: string, itemId: number) {
      const send = sending();
      mac.change(sessionId, rows.get(sessionId)!.items.map((it) => (it.id === itemId ? { ...it, send } : it)));
    },
    /** End the send under way. Quietly: the word doesn't reach the window. */
    end(how: Ending, quietly = false) {
      for (const [sessionId, { items }] of rows) {
        const item = items.find((it) => it.send?.state === 'sending');
        if (!item) continue;
        const next = afterSend(item, how);
        const after = next ? items.map((it) => (it === item ? next : it)) : items.filter((it) => it !== item);
        if (quietly) rows.set(sessionId, { items: after, updatedAt: ++version });
        else mac.change(sessionId, after);
        return;
      }
    },
    /** The session goes by a new id (a /clear, a first prompt): its queue follows, on the Mac and in the window. */
    rekey(from: string, to: string) {
      const row = rows.get(from);
      rows.delete(from);
      if (row) rows.set(to, { ...row, items: row.items.map((it) => ({ ...it, sessionId: to })) });
      useQueueStore.getState().migrateSession(from, to);
    },

    send(sessionId: string, itemId: number, body: { baseUpdatedAt?: number; enter: boolean; released?: boolean }): Response {
      if (mac.refusal) return answer(mac.refusal.body, mac.refusal.status);
      const row = rows.get(sessionId);
      const item = row?.items.find((it) => it.id === itemId);
      if (!row || !item) return answer({ code: 'item_gone' }, 404);
      if (row.updatedAt !== body.baseUpdatedAt) {
        return answer({ code: 'stale', queue: { items: row.items, automation: null, updatedAt: row.updatedAt } }, 409);
      }
      const { text } = getActiveStep(item);
      // Nothing to type: it moves on, as after any step that was taken.
      if (text === '') {
        const prevUpdatedAt = row.updatedAt;
        const next = afterSend(item, 'taken');
        mac.change(sessionId, next ? row.items.map((it) => (it === item ? next : it)) : row.items.filter((it) => it !== item));
        return answer({ success: true, data: { change: { sessionId, itemId, send: null, updatedAt: version, prevUpdatedAt } } }, 202);
      }
      asked.push({ sessionId, itemId, text, enter: body.enter, released: body.released === true, at: Date.now() });
      const send = sending();
      rows.set(sessionId, { items: row.items.map((it) => (it === item ? { ...it, send } : it)), updatedAt: ++version });
      if (mac.agentTakes) setTimeout(() => mac.end('taken'), AGENT_TAKES_MS);
      return answer({ success: true, data: { change: { sessionId, itemId, send, updatedAt: version, prevUpdatedAt: row.updatedAt } } }, 202);
    },

    fetch: vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
      const [, sessionId = '', rest = ''] = /^\/api\/sessions\/([^/]+)\/(.*)$/.exec(url) ?? [];
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const itemId = /^queue\/items\/(\d+)\/send$/.exec(rest)?.[1];
      if (itemId) {
        const reply = mac.send(sessionId, Number(itemId), body);
        if (mac.answerAfter > 0) await new Promise((resolve) => setTimeout(resolve, mac.answerAfter));
        return reply;
      }
      if (rest === 'prompt') {
        if (mac.promptRefusal) return answer(mac.promptRefusal.body, mac.promptRefusal.status);
        prompts.push({ sessionId, text: body.text });
        return answer({ success: true, data: { key: body.key, state: 'pending' } }, 202);
      }
      if (rest !== 'queue') return answer({});
      if (init?.method === 'PUT') {
        rows.set(sessionId, { items: body.items, updatedAt: ++version });
        return answer({ ok: true, updatedAt: version });
      }
      mac.reads++;
      return answer({ sessionId, automation: null, ...(rows.get(sessionId) ?? {}) });
    }),
  };
  return mac;
}

export type FakeMac = ReturnType<typeof createFakeMac>;
