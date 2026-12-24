// test/queueItemRouter.test.ts — POST /api/sessions/:id/queue/items/:itemId/send (Dec 24 2026): the Mac sends one item
// of the queue. It is checked as a prompt sent now is (promptGate.ts), and a repeat for an item already being sent
// gets the same answer. The sender behind it is a fake: nothing reaches a terminal.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false }));
vi.mock('../server/logger.js', () => ({ default: log }));

import { createQueueItemRouter, MAX_LENT_ITEM_CHARS } from '../server/queueItemRouter.js';
import type { PromptGateSession } from '../server/promptGate.js';
import type { QueueSendAnswer, QueueSendRequest } from '../server/queueItemSend.js';

const CHANGE = { sessionId: 's1', itemId: 7, send: { id: 'send-1', state: 'sending' as const, at: 5 }, updatedAt: 12, prevUpdatedAt: 11 };

let server: http.Server;
let base: string;
let session: PromptGateSession;
let foreground: string;
let heard: boolean;
let room: boolean;
let baton: string | null;
let shared: boolean;
let asked: QueueSendRequest[];
let answer: QueueSendAnswer;
let sending: boolean;

beforeEach(async () => {
  session = { sessionId: 's1', terminalId: 'term-1', status: 'waiting' };
  foreground = 'claude';
  heard = true;
  room = true;
  baton = null;
  shared = true;
  asked = [];
  answer = { state: 'sending', change: CHANGE };
  sending = false;
  log.error.mockClear();
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api', createQueueItemRouter({
    requireVisibleSession: (req: Request, res: Response, next: NextFunction) => {
      if (req.params.id === 'hidden') res.status(404).json({ error: 'Session not found' });
      else next();
    },
    isLocal: (req) => req.headers['x-test-remote'] === undefined,
    isPhone: (req) => req.headers['x-test-remote'] === 'phone',
    remoteAccess: () => () => shared,
    stillShared: () => shared,
    clientIdOf: (req) => String(req.headers['x-test-client'] ?? ''),
    getSession: (id) => (id === 's1' ? session : null),
    terminalExists: () => true,
    foregroundProcess: () => foreground,
    terminalHeard: () => heard,
    noteControlActivity: (_s, clientId) => { baton ??= clientId; return baton === clientId; },
    canControl: (_s, clientId) => baton === null || baton === clientId,
    controller: () => (baton ? { label: 'Studio Mac', online: true } : null),
    submitter: { hasRoom: () => room },
    sender: {
      send: async (req) => {
        asked.push(req);
        // The real one asks for the session last, once nothing else is in the way.
        return answer.state === 'sending' && req.claim && !req.claim() ? { state: 'held' } : answer;
      },
      isSending: () => sending,
    },
  }));
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise<void>((r) => server.close(() => r())));

async function send(body: Record<string, unknown> | null = {}, opts: { id?: string; item?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(`${base}/api/sessions/${opts.id ?? 's1'}/queue/items/${opts.item ?? '7'}/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...opts.headers },
    ...(body === null ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const PHONE = { 'x-test-remote': 'phone', 'x-test-client': 'phone-1' };

describe('sending one item', () => {
  it('answers 202 with the item’s mark once it is under way', async () => {
    const res = await send({ baseUpdatedAt: 11, enter: false });
    expect(res).toEqual({ status: 202, json: { success: true, data: { change: CHANGE } } });
    expect(asked[0]).toMatchObject({ sessionId: 's1', terminalId: 'term-1', itemId: 7, baseUpdatedAt: 11, enter: false, behind: 'likely' });
  });

  it('presses Enter unless told not to, with or without a body', async () => {
    await send({});
    await send(null);
    expect(asked.map((a) => a.enter)).toEqual([true, true]);
    expect(asked.map((a) => 'baseUpdatedAt' in a)).toEqual([false, false]);
  });

  it.each([['a list it was built on that is no number', { baseUpdatedAt: 'x' }], ['an item id that is no number', {}]])('400 for %s', async (_why, body) => {
    const res = await send(body, { item: 'x'.repeat(body && 'baseUpdatedAt' in body ? 0 : 3) || '7' });
    expect(res.status).toBe(400);
    expect(asked).toEqual([]);
  });

  it('takes the item itself from a window whose list is too large to save', async () => {
    const item = { id: 7, sessionId: 's1', text: 'look', position: 0, createdAt: 1, images: [{ name: 'a.png', dataUrl: 'data:image/png;base64,QUJD' }] };
    expect((await send({ item })).status).toBe(202);
    expect(asked[0].item).toEqual(item);
    expect(asked[0]).not.toHaveProperty('baseUpdatedAt');
  });

  it.each<[string, Record<string, unknown>]>([
    ['another item than the one named', { id: 8, text: 'x' }],
    ['no item at all', { text: 'x' }],
    ['no words', { id: 7 }],
  ])('400 for %s in its place', async (_why, item) => {
    expect((await send({ item })).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it('413 for one that is too large for any queue', async () => {
    const item = { id: 7, text: 'x', images: [{ name: 'a.png', dataUrl: 'x'.repeat(MAX_LENT_ITEM_CHARS) }] };
    expect(await send({ item })).toMatchObject({ status: 413, json: { code: 'too_large' } });
    expect(asked).toEqual([]);
  });

  it('404 for a session that is hidden or gone', async () => {
    expect((await send({}, { id: 'hidden' })).status).toBe(404);
    expect((await send({}, { id: 'other' })).status).toBe(404);
  });
});

describe('what the sender says when it didn’t', () => {
  it('the queue changed: 409 with the one stored now, as a save gets it', async () => {
    answer = { state: 'stale', row: { items: [{ id: 1 }], automation: null, updatedAt: 40 } };
    expect(await send({ baseUpdatedAt: 11 })).toMatchObject({ status: 409, json: { success: false, code: 'stale', queue: { items: [{ id: 1 }], automation: null, updatedAt: 40 } } });
  });

  it.each<[QueueSendAnswer, number, string]>([
    [{ state: 'gone' }, 404, 'item_gone'],
    [{ state: 'busy' }, 409, 'busy'],
    [{ state: 'photo', change: { ...CHANGE, send: { id: 'x', state: 'photo', at: 1 } } }, 409, 'photo'],
    [{ state: 'in-the-way', why: 'question' }, 409, 'awaiting_answer'],
    [{ state: 'in-the-way', why: 'no-agent' }, 409, 'AGENT_NOT_RUNNING'],
    [{ state: 'too-large', what: 'text' }, 413, 'too_long'],
    [{ state: 'too-large', what: 'photos' }, 413, 'too_large'],
  ])('%j', async (given, status, code) => {
    answer = given;
    expect(await send()).toMatchObject({ status, json: { success: false, code } });
  });
});

describe('the same checks as a prompt sent now', () => {
  it.each<[string, () => void, string]>([
    ['the agent is starting', () => { session.status = 'connecting'; }, 'agent_not_ready'],
    ['a shell is in front', () => { foreground = 'zsh'; }, 'AGENT_NOT_RUNNING'],
    ['the session ended', () => { session.status = 'ended'; }, 'AGENT_NOT_RUNNING'],
    ['a question is open', () => { session.status = 'input'; }, 'awaiting_answer'],
    ['an approval is open', () => { session.status = 'approval'; }, 'awaiting_answer'],
    ['a prompt already waits behind the one being typed', () => { room = false; }, 'busy'],
    ['its start was never confirmed', () => { session.startHeard = false; }, 'agent_not_ready'],
  ])('refused while %s, and nothing is asked of the sender', async (_why, arrange, code) => {
    arrange();
    expect(await send()).toMatchObject({ status: 409, json: { code } });
    expect(asked).toEqual([]);
  });

  it('goes when the person said an unconfirmed agent is ready', async () => {
    session.startHeard = false;
    expect((await send({ released: true })).status).toBe(202);
  });

  it('goes to an agent that runs over ssh', async () => {
    foreground = 'ssh';
    expect((await send()).status).toBe(202);
    expect(asked[0].behind).toBe('likely');
  });

  it('a phone: the screen must show that agent, and access is checked at every keystroke', async () => {
    foreground = 'tmux';
    expect((await send({}, { headers: PHONE })).status).toBe(202);
    expect(asked[0].behind).toBe('seen');
    expect(asked[0].mayDrive!('s1')).toBe(true);
    shared = false;
    expect(asked[0].mayDrive!('s1')).toBe(false);
  });

  it('423 without a device to give the session to', async () => {
    baton = 'mac-1';
    expect(await send({}, { headers: PHONE })).toMatchObject({ status: 423, json: { code: 'control_held' } });
  });

  it('a phone whose send goes nowhere has not taken the session over', async () => {
    answer = { state: 'in-the-way', why: 'question' };
    expect((await send({}, { headers: PHONE })).status).toBe(409);
    expect(baton).toBeNull();
    answer = { state: 'sending', change: CHANGE };
    expect((await send({}, { headers: PHONE })).status).toBe(202);
    expect(baton).toBe('phone-1');
  });

  it('403 for a central: it starts a queued prompt with its own tool', async () => {
    expect(await send({}, { headers: { 'x-test-client': 'mcp:global' } })).toMatchObject({ status: 403, json: { code: 'not_for_centrals' } });
    expect(asked).toEqual([]);
  });
});

it('asked again while it is being sent: the same answer, whatever the terminal shows by now', async () => {
  sending = true;
  session.status = 'working';
  foreground = 'zsh';
  room = false;
  expect((await send()).status).toBe(202);
  expect(asked).toHaveLength(1);
});
