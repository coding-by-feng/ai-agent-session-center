/**
 * "Approval needed" on OpenCode and Antigravity cards (Dec 29 2026), through the real `handleEvent`:
 *   - OpenCode's plugin reports every permission dialog, so the PostToolUse timer never guesses one, and the badge
 *     goes as soon as the dialog is answered (`permission.replied`), not when the command it allowed ends;
 *   - agy's hooks report no dialog, so the timer stays, but only calls it an approval when agy's own dialog is on the
 *     terminal's screen. A screen that can't be read keeps the old rule.
 */
import { describe, it, expect, vi, afterAll, beforeEach } from 'vitest';

const pty = vi.hoisted(() => ({ screen: null as string[] | null }));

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
  readTerminalScreenCells: async () => pty.screen?.map((row) => [...row].map((ch) => ({ ch, bold: false, dim: false }))) ?? null,
}));

vi.useFakeTimers({ now: 1_800_000_000_000 });
const { handleEvent, getSession, linkTerminalToSession } = await import('../server/sessionStore.js');

let n = 0;
function start(cli: string): { id: string; hook: (event: string, extra?: Record<string, unknown>) => void } {
  n += 1;
  const id = `extra-appr-${n}`;
  const hook = (event: string, extra: Record<string, unknown> = {}): void => {
    handleEvent({ session_id: id, hook_event_name: event, cwd: `/tmp/${id}`, tty_path: `/dev/ttys7${n}`, cli_source: cli, permission_mode: 'default', ...extra } as never);
  };
  hook('SessionStart');
  linkTerminalToSession(id, `term-${id}`);
  hook('UserPromptSubmit', { prompt: 'go' });
  return { id, hook };
}
const statusOf = (id: string) => getSession(id)?.status;

beforeEach(() => { pty.screen = null; });
afterAll(() => vi.useRealTimers());

describe('OpenCode', () => {
  it('a slow tool is work, not a dialog: only the plugin’s own report says approval', async () => {
    const { id, hook } = start('opencode');
    for (const tool of ['Bash', 'Read', 'WebFetch']) {
      hook('PreToolUse', { tool_name: tool, tool_input: {} });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(statusOf(id), tool).toBe('working');
      hook('PostToolUse', { tool_name: tool });
    }
    hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'rm x' } });
    hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'rm x' } });
    expect(statusOf(id)).toBe('approval');
  });

  it('allowing it puts the card back to work at once', () => {
    const { id, hook } = start('opencode');
    hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'sleep 600' } });
    hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'sleep 600' } });
    hook('Notification', { notification_type: 'permission_replied' });
    expect(statusOf(id)).toBe('working');
    expect(getSession(id)?.waitingDetail ?? null).toBeNull();
    expect(getSession(id)?.approvalSource ?? null).toBeNull();
  });

  it('an answer that lands after the turn ended changes nothing', () => {
    const { id, hook } = start('opencode');
    hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'x' } });
    hook('Stop', { stop_reason: 'USER_CANCELED' });
    hook('Notification', { notification_type: 'permission_replied' });
    expect(statusOf(id)).toBe('waiting');
  });
});

describe('Antigravity', () => {
  const after = async (screen: string[] | null, tool = 'Bash') => {
    const { id, hook } = start('antigravity');
    hook('PreToolUse', { tool_name: tool, tool_input: { command: 'npm test' } });
    pty.screen = screen;
    await vi.advanceTimersByTimeAsync(20_000);
    return statusOf(id);
  };

  it('a long command with no dialog on screen stays "working"', async () => {
    expect(await after(['● Bash(npm test)', '  running tests', 'esc to cancel'])).toBe('working');
    expect(await after(['● Read(big.log)', 'esc to cancel'], 'Read')).toBe('working');
  });

  it('its dialog on screen is an approval, also when a narrow terminal wraps the question', async () => {
    expect(await after(['Run this command?', '> Yes, allow once', '  No, deny access'])).toBe('approval');
    expect(await after(['│ Allow access to  │', '│ this URL?        │'], 'WebFetch')).toBe('approval');
    expect(await after(['Do you want to proceed?', '> Yes, accept this change'], 'Edit')).toBe('approval');
  });

  it('a screen that can’t be read keeps the timer’s guess', async () => {
    expect(await after(null)).toBe('approval');
  });
});
