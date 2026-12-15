/**
 * A Codex card whose start is confirmed by its screen (Dec 15 2026). Codex sends its first hook only at its first
 * prompt, so a Codex in a folder its trust record does not list, or a restarted one, stayed "startup unconfirmed"
 * (or `connecting`) and its Chat and Formatted view refused every message. The store now reads the rendered screen:
 * the input row confirms the start; a trust prompt or update menu does not. Fake timers; no PTY, no real process:
 * the foreground program and the screen are stubs.
 */
import { describe, it, expect, vi, afterAll, beforeEach } from 'vitest';

const term = vi.hoisted(() => ({
  rows: [] as string[],
  foreground: 'codex',
  taps: new Map<string, (chunk: string) => void>(),
}));

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []), insertFullPrompt: vi.fn(),
}));
vi.mock('../server/wsManager.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../server/wsManager.js')>()), broadcast: vi.fn() }));
vi.mock('../server/processMonitor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/processMonitor.js')>()),
  startMonitoring: vi.fn(), stopMonitoring: vi.fn(), startExternalDiscovery: vi.fn(),
}));
vi.mock('../server/sshManager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/sshManager.js')>()),
  getForegroundProcess: () => term.foreground,
  readTerminalScreenCells: async () => term.rows.map((r) => [...r].map((ch) => ({ ch, dim: false }))),
  tapTerminalOutput: (id: string, listener: (chunk: string) => void) => {
    term.taps.set(id, listener);
    return () => { if (term.taps.get(id) === listener) term.taps.delete(id); };
  },
}));

vi.useFakeTimers({ now: 1_800_000_000_000 });
const { getSession, createTerminalSession, reconnectSessionTerminal } = await import('../server/sessionStore.js');

const INPUT = ['>_ OpenAI Codex (v0.177.4)', '', '› Ask Codex to do anything', '', '  GPT-6.3-Astra low · ~/x'];
const LIVE_INPUT = '\x1b[1m>_ OpenAI Codex\x1b[0m (v0.177.4)\x1b[27;1H\x1b[1m›\x1b[22m \x1b[2mAsk Codex to do anything';
const LIVE_MENU = 'Update available\x1b[5;1H› 1. Update now\x1b[6;1H  2. Skip';
const TRUST = ['Do you trust the contents of this directory?', '› 1. Yes, continue', '  2. No, quit'];
let n = 0;

beforeEach(() => {
  term.rows = INPUT;
  term.foreground = 'codex';
});
afterAll(() => vi.useRealTimers());

describe('a new Codex card in a folder its trust record does not list', () => {
  it('turns idle heard at the connecting timeout when its screen shows the input row', async () => {
    const id = `codex-new-${++n}`;
    await createTerminalSession(id, { host: 'localhost', workingDir: `/tmp/untrusted-${id}`, command: 'codex' });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(getSession(id)?.status).toBe('idle');
    expect(getSession(id)?.startHeard).toBeUndefined();
  });

  it('stays unconfirmed when its screen shows the trust prompt', async () => {
    term.rows = TRUST;
    const id = `codex-new-${++n}`;
    await createTerminalSession(id, { host: 'localhost', workingDir: `/tmp/untrusted-${id}`, command: 'codex' });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(getSession(id)?.status).toBe('idle');
    expect(getSession(id)?.startHeard).toBe(false);
  });
});

describe('a restarted Codex card (the live watch, never the old screen)', () => {
  const restart = async (): Promise<[string, string]> => {
    const id = `codex-re-${++n}`;
    await createTerminalSession(id, { host: 'localhost', workingDir: `/tmp/untrusted-${id}`, command: 'codex' });
    await vi.advanceTimersByTimeAsync(31_000);
    const t = `${id}-new`;
    reconnectSessionTerminal(id, t);
    expect(getSession(id)?.status).toBe('connecting');
    return [id, t];
  };

  it('leaves connecting within seconds, well inside a held prompt’s 90 s, once its own output settles at its input', async () => {
    const [id, t] = await restart();
    term.taps.get(t)?.(LIVE_INPUT);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(getSession(id)?.status).toBe('idle');
    expect(getSession(id)?.startHeard).toBeUndefined();
  });

  it('ignores an input row left on the screen by an older Codex: no new output keeps it connecting', async () => {
    const [id] = await restart(); // term.rows still shows an input row
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getSession(id)?.status).toBe('connecting');
  });

  it('at the 2-minute resume timeout an old input row on screen is not a confirmation', async () => {
    const [id] = await restart();
    await vi.advanceTimersByTimeAsync(140_000);
    expect(getSession(id)?.status).toBe('idle');
    expect(getSession(id)?.startHeard).toBe(false);
  });

  it('keeps connecting while a menu shows, or when codex is not the foreground program', async () => {
    const [a, ta] = await restart();
    term.taps.get(ta)?.(LIVE_MENU);
    term.foreground = 'zsh';
    const [b, tb] = await restart();
    term.taps.get(tb)?.(LIVE_INPUT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getSession(a)?.status).toBe('connecting');
    expect(getSession(b)?.status).toBe('connecting');
  });
});
