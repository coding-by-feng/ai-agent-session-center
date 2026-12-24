// test/queueItemWiring.test.ts — one item of the queue, sent by the live server (queueItemWiring.ts): the real gate,
// sender, session store and hook pipeline. The PTY layer, the stored queues and the photo folder are fakes, and the
// process monitor's scans and kills are switched off: nothing is spawned, typed into a real terminal, killed or saved
// on the Mac.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, beforeAll, afterAll, beforeEach, expect, vi } from 'vitest';

const mem = vi.hoisted(() => ({
  queues: new Map<string, { items: unknown[]; automation: unknown; updatedAt: number }>(),
  sent: [] as Array<Record<string, unknown>>,
}));
vi.mock('../server/db.js', async () => {
  const { nextQueueVersion } = await import('../server/sessionQueueCodec.js');
  return {
    upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
    updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
    insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
    deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []), dbHandle: () => null,
    getSessionQueue: (id: string) => {
      const q = mem.queues.get(id);
      return q ? { sessionId: id, ...q } : null;
    },
    upsertSessionQueue: (id: string, items: unknown[], automation: unknown) => {
      const row = { items, automation, updatedAt: nextQueueVersion(mem.queues.get(id)?.updatedAt, Date.now()) };
      mem.queues.set(id, row);
      return { sessionId: id, ...row };
    },
    getQueuesBeingSent: () => [...mem.queues].filter(([, q]) => JSON.stringify(q.items).includes('"state":"sending"')).map(([sessionId, q]) => ({ sessionId, ...q })),
    default: {},
  };
});
vi.mock('../server/queueSent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/queueSent.js')>();
  return { ...actual, sqliteQueueSentStore: () => ({ add: (record: Record<string, unknown>) => { mem.sent.push(record); }, list: () => [] }) };
});

const pty = vi.hoisted(() => ({ write: vi.fn(), screen: null as unknown, front: 'claude' }));
const T = 'term-queue-w';
const S = 'uuid-queue-w';
vi.mock('../server/sshManager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/sshManager.js')>();
  return {
    ...actual,
    createTerminal: vi.fn(async () => { throw new Error('no terminals in this test'); }),
    writeWhenReady: vi.fn(),
    getTerminals: () => [{ terminalId: 'term-queue-w', isOps: false }],
    writeToTerminal: pty.write,
    getTerminalSessionId: () => null,
    isOpsTerminal: () => false,
    getForegroundProcess: () => pty.front,
    readTerminalScreenCells: async () => pty.screen,
  };
});
vi.mock('../server/processMonitor.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/processMonitor.js')>();
  return {
    ...actual,
    startMonitoring: vi.fn(), stopMonitoring: vi.fn(), startExternalDiscovery: vi.fn(), stopExternalDiscovery: vi.fn(),
    findClaudeProcess: vi.fn(() => null), terminateProcessTree: vi.fn(async () => false),
    reapPtyChildren: vi.fn(), listChildPids: vi.fn(() => []),
  };
});
vi.mock('../server/queueImages.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/queueImages.js')>();
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  return { ...actual, QUEUE_IMAGES_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-queue-item-images-')) };
});

import express from 'express';
import { createServer, type Server } from 'http';
import { agentScreen, plainScreen } from './helpers/agentScreens.js';

let server: Server;
let base = '';
let project = '';
let hooks: typeof import('../server/hookProcessor.js');
let broadcasts: Array<Record<string, unknown>>;

const hook = (event: string, extra: Record<string, unknown> = {}): void => {
  hooks.processHookEvent({ session_id: S, hook_event_name: event, agent_terminal_id: T, cwd: project, tty_path: '/dev/ttys951', ...extra } as never);
};
const item = (id: number, extra: Record<string, unknown> = {}) => ({ id, sessionId: S, text: `queued ${id}`, position: id, createdAt: id, ...extra });
const queue = () => mem.queues.get(S)!.items as Array<Record<string, unknown>>;
const typed = () => pty.write.mock.calls.map(([, data]) => data as string);
const told = (type: string) => broadcasts.filter((m) => m.type === type);

async function send(itemId: number, body: Record<string, unknown> = {}) {
  const res = await fetch(`${base}/api/sessions/${S}/queue/items/${itemId}/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  project = mkdtempSync(join(tmpdir(), 'aasc-queue-item-'));
  hooks = await import('../server/hookProcessor.js');
  const store = await import('../server/sessionStore.js');
  await store.createTerminalSession(T, { host: 'localhost', workingDir: project, command: 'claude' });
  hook('SessionStart');
  // Left by a restart: seen before the route is there.
  mem.queues.set('cut-off', { items: [item(1, { send: { id: 'x', state: 'sending', at: 1 } })], automation: null, updatedAt: 1 });
  const { createServerQueueItemRouter } = await import('../server/queueItemWiring.js');
  const { default: apiRouter } = await import('../server/apiRouter.js');
  const app = express();
  app.use(express.json());
  const { createServerPromptRouter } = await import('../server/promptWiring.js');
  app.use('/api', createServerQueueItemRouter(), createServerPromptRouter(), apiRouter);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
  const ws = await import('../server/wsManager.js');
  ws.onBroadcast((message: Record<string, unknown>) => { broadcasts.push(message); });
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  const { QUEUE_IMAGES_DIR } = await import('../server/queueImages.js');
  expect(QUEUE_IMAGES_DIR).toContain('aasc-queue-item-images-');
  for (const dir of [project, QUEUE_IMAGES_DIR]) rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  broadcasts = [];
  mem.sent.length = 0;
  pty.write.mockReset();
  pty.screen = null;
  pty.front = 'claude';
  hook('Stop');
});

describe('one queued prompt on the live server', () => {
  it('goes through the Mac’s sender, and leaves the queue when the agent’s hook says it has it', async () => {
    mem.queues.set(S, { items: [item(1, { text: 'fix it\\nand test it' }), item(2)], automation: null, updatedAt: 100 });
    const res = await send(1, { baseUpdatedAt: 100 });
    expect(res.status).toBe(202);
    expect(queue()[0]).toMatchObject({ id: 1, send: { state: 'sending' } });
    expect(told('queue_item')).toEqual([expect.objectContaining({ sessionId: S, itemId: 1, prevUpdatedAt: 100, send: expect.objectContaining({ state: 'sending' }) })]);
    await vi.waitFor(() => expect(typed()).toEqual(['fix it\nand test it', '\r']), { timeout: 3_000 });
    expect(queue()).toHaveLength(2);
    hook('UserPromptSubmit', { prompt: 'fix it\nand test it' });
    await vi.waitFor(() => expect(queue()).toEqual([item(2)]));
    expect(told('queue_update').at(-1)).toMatchObject({ sessionId: S, items: [item(2)], originClientId: null });
    // The CONVERSATION badge.
    expect(mem.sent).toEqual([expect.objectContaining({ sessionId: S, text: 'fix it and test it' })]);
    expect(told('queue_sent')).toHaveLength(1);
  });

  it('types a photo’s path under the text, from the photo folder', async () => {
    mem.queues.set(S, { items: [item(1, { images: [{ name: 'a.png', dataUrl: 'data:image/png;base64,QUJD' }] })], automation: null, updatedAt: 100 });
    expect((await send(1)).status).toBe(202);
    const [text, path] = typed()[0].split('\n');
    expect(text).toBe('queued 1');
    expect(readFileSync(path, 'utf8')).toBe('ABC');
    await vi.waitFor(() => expect(typed()).toHaveLength(2), { timeout: 5_000 });
    hook('UserPromptSubmit', { prompt: 'queued 1' });
    await vi.waitFor(() => expect(queue()).toEqual([]));
  });

  it('types nothing while a question no hook reported is on the screen', async () => {
    mem.queues.set(S, { items: [item(1)], automation: null, updatedAt: 100 });
    pty.screen = agentScreen('claude-question');
    expect(await send(1)).toMatchObject({ status: 409, json: { code: 'awaiting_answer' } });
    expect(typed()).toEqual([]);
    expect(queue()).toEqual([item(1)]);
  });

  it.each([
    ['the shell that ssh fell back to', () => agentScreen('tmux-claude-left')],
    ['a prompt AASC doesn’t know, with no agent in sight', () => plainScreen('Resume this session with:', '╭─ kason@vps ~/site  main', '╰─ ', '')],
  ])('types nothing at %s', async (_where, screen) => {
    mem.queues.set(S, { items: [item(1)], automation: null, updatedAt: 100 });
    pty.front = 'tmux';
    pty.screen = screen();
    expect(await send(1)).toMatchObject({ status: 409, json: { code: 'AGENT_NOT_RUNNING' } });
    expect(typed()).toEqual([]);
  });

  it('typed for the person to send (Auto-Enter off): AASC knows those words are still in the box', async () => {
    const { hasTypedSinceEnter, isSendPending } = await import('../server/inputBoxCapture.js');
    mem.queues.set(S, { items: [item(1)], automation: null, updatedAt: 100 });
    expect((await send(1, { enter: false })).status).toBe(202);
    await vi.waitFor(() => expect(typed()).toEqual(['queued 1']));
    // Nothing moves them to the queue box between a send's text and its Enter…
    expect(isSendPending(T)).toBe(true);
    await vi.waitFor(() => expect(queue()).toEqual([]), { timeout: 3_000 });
    // …and no Claude update restarts the session over them.
    expect(hasTypedSinceEnter(T)).toBe(true);
  });

  it('sent: nothing is left in the box', async () => {
    const { hasTypedSinceEnter, isSendPending } = await import('../server/inputBoxCapture.js');
    mem.queues.set(S, { items: [item(1)], automation: null, updatedAt: 100 });
    await send(1);
    await vi.waitFor(() => expect(typed()).toContain('\r'), { timeout: 3_000 });
    expect([hasTypedSinceEnter(T), isSendPending(T)]).toEqual([false, false]);
    hook('UserPromptSubmit', { prompt: 'queued 1' });
    await vi.waitFor(() => expect(queue()).toEqual([]));
  });

  it('a window that saves an older list doesn’t bring a sent prompt back', async () => {
    mem.queues.set(S, { items: [item(1), item(2)], automation: null, updatedAt: 100 });
    await send(1);
    await vi.waitFor(() => expect(typed()).toContain('\r'), { timeout: 3_000 });
    hook('UserPromptSubmit', { prompt: 'queued 1' });
    await vi.waitFor(() => expect(queue()).toEqual([item(2)]));
    const res = await fetch(`${base}/api/sessions/${S}/queue`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [item(1), item(2), item(3)], automation: null, originClientId: 'old:1' }),
    });
    expect(await res.json()).toMatchObject({ ok: true, items: [item(2), item(3)] });
    expect(queue()).toEqual([item(2), item(3)]);
  });

  it('a prompt a restart cut off reads "not taken"', () => {
    expect(mem.queues.get('cut-off')!.items).toEqual([expect.objectContaining({ send: expect.objectContaining({ state: 'not-taken', why: 'restarted' }) })]);
  });
});

describe('a chat’s message that met a question on the live server', () => {
  const sendMessage = async (key: string, text: string) => (await fetch(`${base}/api/sessions/${S}/prompt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, text, ifNotTaken: 'queue' }),
  })).status;
  const stateOf = async (key: string) => ((await (await fetch(`${base}/api/sessions/${S}/prompt/${key}`)).json()) as { data: Record<string, unknown> }).data;

  it('waits first in the queue, goes out once it is answered, and leaves when the agent has it', async () => {
    mem.queues.set(S, { items: [item(1)], automation: null, updatedAt: 100 });
    pty.screen = agentScreen('claude-question');
    expect(await sendMessage('phone-wiring-1', 'and add a test')).toBe(202);
    await vi.waitFor(async () => expect(await stateOf('phone-wiring-1')).toMatchObject({ queued: true, why: 'question' }), { timeout: 5_000 });
    expect(typed()).toEqual([]);
    expect(queue().map((i) => i.text)).toEqual(['and add a test', 'queued 1']);
    pty.screen = null;
    hook('Stop');
    await vi.waitFor(() => expect(typed()).toEqual(['and add a test', '\r']), { timeout: 8_000 });
    hook('UserPromptSubmit', { prompt: 'and add a test' });
    await vi.waitFor(() => expect(queue().map((i) => i.text)).toEqual(['queued 1']));
  }, 20_000);

  it('leaves the queue unsent when the agent takes it by itself', async () => {
    mem.queues.set(S, { items: [], automation: null, updatedAt: 200 });
    pty.screen = agentScreen('claude-notice-menu');
    await sendMessage('phone-wiring-2', 'keep going');
    await vi.waitFor(() => expect(queue()).toHaveLength(1), { timeout: 5_000 });
    pty.screen = null;
    hook('UserPromptSubmit', { prompt: 'keep going' });
    expect(queue()).toEqual([]);
    expect(typed()).toEqual([]);
  }, 20_000);
});
