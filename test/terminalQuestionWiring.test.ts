/**
 * The whole way of a question only the terminal shows (Dec 24 2026), wired as the server wires it: what Claude drew →
 * the card asks → a device answers → the right keys reach the terminal → the card is at rest. The screens are real
 * (test/fixtures/agent-screens.json); no PTY is written.
 */
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ScreenCell } from '../server/headlessScreen.js';
import { agentScreen } from './helpers/agentScreens.js';

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []), default: {},
}));
const untaken = vi.hoisted(() => ({ look: vi.fn() }));
vi.mock('../server/untakenWiring.js', () => ({ serverUntakenPrompts: () => untaken }));

const pty = vi.hoisted(() => ({
  chunk: null as ((terminalId: string, data: string) => void) | null,
  screen: null as unknown,
  keys: [] as string[],
  front: 'claude',
}));
vi.mock('../server/sshManager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/sshManager.js')>();
  return {
    ...actual,
    registerTerminalChunkCallback: (cb: (terminalId: string, data: string) => void) => { pty.chunk = cb; },
    readTerminalScreenCells: vi.fn(async () => pty.screen),
    getForegroundProcess: () => pty.front,
    getTerminals: () => [{ terminalId: 'term-w' }],
    writeToTerminal: (_id: string, data: string) => { pty.keys.push(data); press(data); },
  };
});

const { handleEvent, getSession, linkTerminalToSession } = await import('../server/sessionStore.js');
const { AT_TERMINAL_MS, createServerTerminalQuestions } = await import('../server/terminalQuestionWiring.js');
const { noteControlActivity } = await import('../server/presenceManager.js');

/** The trust dialog with `❯` on row `at`, as Claude redraws it. */
const TRUST = agentScreen('claude-trust');
const EMPTY = agentScreen('claude-empty');
const text = (row: ScreenCell[]) => row.map((c) => c.ch).join('');
function movedDown(cells: ScreenCell[][]): ScreenCell[][] {
  const from = cells.findIndex((row) => /^\s*❯/u.test(text(row)));
  const at = cells[from].findIndex((c) => c.ch === '❯');
  return cells.map((row, i) => row.map((c, x) => (x !== at ? c : i === from ? { ...c, ch: ' ' } : i === from + 1 ? { ...c, ch: '❯' } : c)));
}
function press(key: string): void {
  if (key === '\x1b[B') pty.screen = movedDown(pty.screen as ScreenCell[][]);
  if (key === '\r') pty.screen = EMPTY;
}

let server: Server;
let base = '';
const answered = vi.fn();
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', createServerTerminalQuestions(answered));
  server = createServer(app);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const hook = (event: string) => handleEvent({ session_id: 'wired', hook_event_name: event, cwd: '/tmp/wired', tty_path: '/dev/ttys799' } as never);
  hook('SessionStart');
  hook('UserPromptSubmit');
  hook('Stop');
  linkTerminalToSession('wired', 'term-w');
});
afterAll(() => new Promise<void>((done) => { server.close(() => done()); }));

describe('a terminal question, end to end', () => {
  it('reaches the card, takes an answer from a device, and leaves the card at rest', async () => {
    pty.screen = TRUST;
    pty.chunk?.('term-w', '❯ No, exit');
    await vi.waitFor(() => expect(getSession('wired')?.terminalQuestion?.title).toBe('Trust this folder?'), { timeout: 4000 });
    expect(getSession('wired')).toMatchObject({ status: 'input', approvalSource: 'screen' });
    const question = getSession('wired')!.terminalQuestion!;
    const yes = question.options.findIndex((o) => o.label.startsWith('Yes'));

    const res = await fetch(`${base}/sessions/wired/terminal-question/answer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: question.id, choice: yes }),
    });
    expect(res.status).toBe(200);
    expect(pty.keys).toEqual(['\x1b[B', '\r']);
    expect(getSession('wired')).toMatchObject({ status: 'idle', terminalQuestion: null });
    expect(answered).toHaveBeenCalledTimes(1);
    expect(untaken.look).toHaveBeenLastCalledWith('wired');
  });

  it('presses nothing once the agent has ended, though its question is still drawn', async () => {
    pty.keys.length = 0;
    pty.screen = TRUST;
    pty.chunk?.('term-w', '❯ No, exit');
    await vi.waitFor(() => expect(getSession('wired')?.terminalQuestion?.title).toBe('Trust this folder?'), { timeout: 4000 });
    const { id } = getSession('wired')!.terminalQuestion!;
    // In front when the request comes in, gone by the time of the key.
    let asked = 0;
    Object.defineProperty(pty, 'front', { configurable: true, get: () => ((asked += 1) > 1 ? 'zsh' : 'claude') });
    const res = await fetch(`${base}/sessions/wired/terminal-question/answer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, choice: 1 }),
    });
    Object.defineProperty(pty, 'front', { configurable: true, writable: true, value: 'claude' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(pty.keys).toEqual([]);
  });

  it('a question met right after a message from a phone alerts once the phone is quiet', async () => {
    pty.screen = EMPTY;
    pty.chunk?.('term-w', '> ');
    await vi.waitFor(() => expect(getSession('wired')?.terminalQuestion).toBeNull(), { timeout: 4000 });
    noteControlActivity('wired', 'phone-1');
    const later = vi.spyOn(globalThis, 'setTimeout');
    pty.screen = TRUST;
    pty.chunk?.('term-w', '❯ No, exit');
    await vi.waitFor(() => expect(getSession('wired')?.terminalQuestion?.title).toBe('Trust this folder?'), { timeout: 4000 });
    expect(getSession('wired')?.status).toBe('idle');
    const check = later.mock.calls.find(([, ms]) => ms === AT_TERMINAL_MS)![0] as () => void;
    later.mockRestore();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + AT_TERMINAL_MS + 1);
    check();
    clock.mockRestore();
    expect(getSession('wired')?.status).toBe('input');
  });

  it('does not read a shell', async () => {
    pty.screen = EMPTY;
    pty.chunk?.('term-w', '> ');
    await vi.waitFor(() => expect(getSession('wired')?.terminalQuestion).toBeNull(), { timeout: 4000 });
    pty.front = 'zsh';
    pty.screen = TRUST;
    pty.chunk?.('term-w', '❯ ls');
    await new Promise((done) => setTimeout(done, 3200));
    expect(getSession('wired')?.terminalQuestion).toBeNull();
  }, 15_000);
});
