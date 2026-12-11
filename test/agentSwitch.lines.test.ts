// agentSwitch.lines.test.ts — Switch agent's launch lines with the real resume builder (apiRouter's
// buildResumeCommand): a fresh target never resumes anything, and switching back resumes the remembered id.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import type { Session } from '../src/types/session.js';
import { planSwitch } from '../server/agentSwitch.js';

// Mock the heavy side-effecting deps so importing apiRouter is clean.
vi.mock('../server/wsManager.js', async () => {
  const actual = await vi.importActual<typeof import('../server/wsManager.js')>('../server/wsManager.js');
  return { ...actual, broadcast: vi.fn() };
});
vi.mock('../server/sshManager.js', async () => {
  const actual = await vi.importActual<typeof import('../server/sshManager.js')>('../server/sshManager.js');
  return { ...actual, createTerminal: vi.fn(), writeWhenReady: vi.fn(), closeTerminal: vi.fn() };
});
// apiRouter imports the SQLite module for unrelated routes. Keep this pure
// command-builder suite independent of the Electron-vs-Node native ABI.
vi.mock('../server/db.js', () => ({}));

let buildResumeCommand: typeof import('../server/apiRouter.js').buildResumeCommand;

beforeAll(async () => {
  ({ buildResumeCommand } = await import('../server/apiRouter.js'));
});


const UUID = '11111111-2222-3333-4444-555555555555';
const card = (extra: Partial<Session>) => ({
  sessionId: UUID, status: 'waiting', cliSource: 'claude', startupCommand: "claude --model opus --permission-mode bypassPermissions --resume 'x'",
  projectPath: '/p', title: 'Fix bar', model: 'opus', ...extra,
}) as unknown as Session;

describe('Switch agent lines (real builder)', () => {
  it('Claude to Codex starts a plain fresh codex', () => {
    const plan = planSwitch(card({}), 'codex', UUID, buildResumeCommand);
    expect(plan.line).toBe('codex');
    expect(plan.startupCommand).toBe('codex');
  });
  it('Claude to OpenCode starts it fresh, standalone', () => {
    const plan = planSwitch(card({}), 'opencode', UUID, buildResumeCommand);
    expect(plan.line).toMatch(/^opencode\b/);
    expect(plan.line).toContain('--standalone');
    expect(plan.line).not.toMatch(/ -s /);
  });
  it('Codex to Claude fresh: no --resume, the title kept', () => {
    const plan = planSwitch(card({ cliSource: 'codex', startupCommand: 'codex' }), 'claude', UUID, buildResumeCommand);
    expect(plan.line).not.toContain('--resume');
    expect(plan.line).toContain('Fix bar');
  });
  it('back to Claude resumes its remembered id with its own flags', () => {
    const plan = planSwitch(card({ cliSource: 'codex', startupCommand: 'codex',
      agentHistory: [{ kind: 'claude', sessionId: UUID, command: 'claude --model opus', at: 1 }] }), 'claude', 'aaaaaaaa-2222-3333-4444-555555555555', buildResumeCommand);
    expect(plan.line).toContain(`--resume '${UUID}'`);
    expect(plan.line).toContain('--model opus');
    expect(plan.startupCommand).not.toContain('--resume');
  });
});
