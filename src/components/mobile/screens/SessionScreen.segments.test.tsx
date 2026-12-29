// SessionScreen.segments.test.tsx — the session's tabs after AASC-56: a Claude /
// Codex session shows Chat · Changes · Project and its terminal is a screen
// pushed over Chat (no tabs on it, Back returns to Chat); a plain shell shows
// Terminal · Project. The segments' own content has its own tests: here they are
// stand-ins that say what they were given and offer their "Open terminal".
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('../chat/ChatView', () => ({
  default: ({ onTerminal, onOpenFile, composer }: { onTerminal: () => void; onOpenFile?: (relPath: string) => void; composer?: boolean }) => (
    <>
      <span data-testid="chat-composer-below">{composer ? 'yes' : 'no'}</span>
      <button type="button" onClick={onTerminal}>chat: open terminal</button>
      <button type="button" onClick={() => onOpenFile?.('/docs/plan.md')}>chat: open docs/plan.md</button>
    </>
  ),
}));
vi.mock('../chat/ChatFooter', () => ({ default: () => <div data-testid="chat-footer" /> }));
vi.mock('../chat/ChangesView', () => ({
  default: ({ onTerminal }: { onTerminal: () => void }) => <button type="button" onClick={onTerminal}>changes: open terminal</button>,
  ChangesBadge: () => null,
}));
vi.mock('./SessionTerminal', () => ({ default: ({ session }: { session: Session }) => <div data-testid="terminal">{session.sessionId}</div> }));
vi.mock('../views/PhonePrompts', () => ({
  default: ({ sessionId, onUseAgain }: { sessionId?: string; onUseAgain?: (text: string) => void }) => (
    <button type="button" data-testid="prompts" onClick={() => onUseAgain?.('run it again')}>{sessionId}</button>
  ),
}));
vi.mock('@/components/session/AgentsTab', () => ({
  default: ({ sessionId, onOpenTeammate, backLayer }: { sessionId: string; onOpenTeammate?: (id: string) => void; backLayer?: (close: () => void) => () => void }) => (
    <>
      <button type="button" data-testid="agents" onClick={() => onOpenTeammate?.('mate')}>{sessionId}</button>
      <button type="button" data-testid="agents-open-subagent" onClick={() => backLayer?.(() => { (globalThis as { closedSubagent?: boolean }).closedSubagent = true; })}>open</button>
    </>
  ),
}));
vi.mock('../PhoneProjectBrowser', () => ({
  default: ({ projectPath, sessionId }: { projectPath: string; sessionId: string }) => <div data-testid="project">{sessionId}:{projectPath}</div>,
}));

vi.mock('@/components/session/NotesTab', () => ({ default: ({ sessionId, keepDraft }: { sessionId: string; keepDraft?: boolean }) => <div data-testid="notes">{sessionId}:{String(keepDraft)}</div> }));
import SessionScreen from './SessionScreen';
import { useNotesStore } from '@/stores/notesStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
import { useUiStore } from '@/stores/uiStore';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import type { SessionSegment } from '@/lib/chat/phoneRoutes';
import { closeTopBackLayer } from '@/lib/backLayers';

const base = {
  title: 'web', projectName: 'web', projectPath: '/w/web', status: 'idle', source: 'ssh', terminalId: 'term-1',
  startedAt: 0, lastActivityAt: 0, events: [], promptHistory: [], toolLog: [], responseLog: [],
};
const claude = { ...base, sessionId: 's1', cliSource: 'claude' } as unknown as Session;
const shell = { ...base, sessionId: 'sh', title: 'zsh', startupCommand: 'zsh' } as unknown as Session;

const stack = () => usePhoneNavStore.getState().stacks.sessions;

function show(session: Session, segment: SessionSegment, below: string[] = []) {
  usePhoneNavStore.setState({
    tab: 'sessions',
    stacks: { ...defaultStacks(), sessions: ['/sessions', ...below, `/sessions/${session.sessionId}/${segment}`] },
  });
  return render(<SessionScreen sessionId={session.sessionId} segment={segment} />);
}

const tabNames = () => within(screen.getByRole('tablist', { name: 'Session view' })).getAllByRole('tab').map((t) => t.textContent);

beforeEach(() => {
  useWsStore.setState({ snapshotReceived: true, connected: true });
  useSessionStore.setState({ sessions: new Map([['s1', claude], ['sh', shell]]), selectedSessionId: null });
});

describe('a Claude / Codex session', () => {
  it('shows Chat · Changes · Project, and no Terminal tab', () => {
    show(claude, 'chat');
    expect(tabNames()).toEqual(['Chat', 'Changes', 'Project', 'Prompts', 'Agents', 'Commands', 'Notes']);
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows its notes in the Notes tab, with how many (Dec 25 2026)', async () => {
    const note = (id: number) => ({ id, sessionId: 's1', text: 'n', createdAt: id, updatedAt: id });
    useNotesStore.setState({ notes: new Map([['s1', [note(2), note(1)]]]), loadNotes: vi.fn(async () => true) });
    show(claude, 'notes');
    expect(screen.getByRole('tab', { name: /^Notes/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /^Notes/ }).textContent).toBe('Notes2, 2 notes');
    expect((await screen.findByTestId('notes')).textContent).toBe('s1:true');
    act(() => useNotesStore.setState({ notes: new Map() }));
  });

  it('uses the compact tabs, to leave the conversation more room', () => {
    show(claude, 'chat');
    expect(screen.getByRole('tablist', { name: 'Session view' })).toHaveAttribute('data-size', 'compact');
  });

  it('shows the project read-only in the Project tab', async () => {
    show(claude, 'project');
    expect(screen.getByRole('tab', { name: 'Project' })).toHaveAttribute('aria-selected', 'true');
    expect((await screen.findByTestId('project')).textContent).toBe('s1:/w/web');
  });

  it('lists this session’s prompts in the Prompts tab', async () => {
    show(claude, 'prompts');
    expect(screen.getByRole('tab', { name: 'Prompts' })).toHaveAttribute('aria-selected', 'true');
    expect((await screen.findByTestId('prompts')).textContent).toBe('s1');
  });

  it('shows the desktop AGENTS tab in the Agents tab; a teammate opens its own session over this one', async () => {
    const user = userEvent.setup();
    show(claude, 'agents');
    expect(screen.getByRole('tab', { name: 'Agents' })).toHaveAttribute('aria-selected', 'true');
    const agents = await screen.findByTestId('agents');
    expect(agents.textContent).toBe('s1');
    await user.click(agents);
    expect(stack()).toEqual(['/sessions', '/sessions/s1/agents', '/sessions/mate/chat']);
  });

  it('the phone’s Back closes an open subagent before it leaves the session', async () => {
    const user = userEvent.setup();
    show(claude, 'agents');
    await user.click(await screen.findByTestId('agents-open-subagent'));
    act(() => { closeTopBackLayer(); });
    expect((globalThis as { closedSubagent?: boolean }).closedSubagent).toBe(true);
    expect(stack()).toEqual(['/sessions', '/sessions/s1/agents']);
  });

  it('counts the agents at work on the Agents tab, as the desktop tab does', () => {
    // Sessions it created, not subagent runs (Dec 23 2026).
    const busy = { ...claude, status: 'working', subagents: [{ agentId: 'a1', agentType: 'Explore', status: 'working', startedAt: 0, lastActivityAt: 0, toolCount: 1 }] } as unknown as Session;
    const kid = { ...claude, sessionId: 'k1', status: 'working', openedBy: { sessionId: 's1', centralId: null, at: 1 } } as unknown as Session;
    useSessionStore.setState({ sessions: new Map([['s1', busy], ['k1', kid]]) });
    show(busy, 'chat');
    expect(screen.getByRole('tab', { name: /^Agents/ }).textContent).toBe('Agents1, 1 agent working');
  });

  it('"Use again" puts a prompt in the composer and goes back to Chat (never sends it)', async () => {
    const user = userEvent.setup();
    useComposerDraftStore.setState({ drafts: {} });
    show(claude, 'prompts');
    await user.click(await screen.findByTestId('prompts'));
    expect(useComposerDraftStore.getState().drafts.s1).toBe('run it again');
    expect(stack()).toEqual(['/sessions', '/sessions/s1/chat']);
  });

  it('says so when the session has no project folder', () => {
    useSessionStore.setState({ sessions: new Map([['s1', { ...claude, projectPath: '' } as Session]]) });
    show(claude, 'project');
    expect(screen.getByText('No project folder')).toBeInTheDocument();
  });

  it('switches tabs in place', async () => {
    const user = userEvent.setup();
    show(claude, 'chat');
    await user.click(screen.getByRole('tab', { name: 'Project' }));
    expect(stack()).toEqual(['/sessions', '/sessions/s1/project']);
  });

  it('opens the terminal over Chat from Chat’s "Open terminal"', async () => {
    const user = userEvent.setup();
    show(claude, 'chat');
    await user.click(screen.getByRole('button', { name: 'chat: open terminal' }));
    expect(stack()).toEqual(['/sessions', '/sessions/s1/chat', '/sessions/s1/terminal']);
  });

  it('opens it from Changes with Chat under it', async () => {
    const user = userEvent.setup();
    show(claude, 'changes');
    await user.click(screen.getByRole('button', { name: 'changes: open terminal' }));
    expect(stack()).toEqual(['/sessions', '/sessions/s1/chat', '/sessions/s1/terminal']);
  });

  it('offers Terminal in the ⋯ menu', async () => {
    const user = userEvent.setup();
    show(claude, 'project');
    await user.click(screen.getByRole('button', { name: 'Session actions' }));
    await user.click(await screen.findByRole('button', { name: /^Terminal/ }));
    expect(stack()).toEqual(['/sessions', '/sessions/s1/chat', '/sessions/s1/terminal']);
  });
});

describe('its terminal screen', () => {
  it('opens full screen with no tabs, and Back returns to Chat', async () => {
    const user = userEvent.setup();
    show(claude, 'terminal', ['/sessions/s1/chat']);
    expect(screen.getByTestId('terminal').textContent).toBe('s1');
    expect(screen.queryByRole('tablist', { name: 'Session view' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Back to Chat' }));
    expect(stack()).toEqual(['/sessions', '/sessions/s1/chat']);
  });

  it('has no Terminal row in its ⋯ menu', async () => {
    const user = userEvent.setup();
    show(claude, 'terminal', ['/sessions/s1/chat']);
    await user.click(screen.getByRole('button', { name: 'Session actions' }));
    await screen.findByTestId('session-menu-sheet');
    expect(screen.queryByRole('button', { name: /^Terminal/ })).toBeNull();
  });
});

describe('its terminal screen, kept honest (AASC-56 review)', () => {
  it('puts Chat back under a terminal left without it (a stack saved before AASC-56, a late CLI)', async () => {
    show(claude, 'terminal');
    await waitFor(() => expect(stack()).toEqual(['/sessions', '/sessions/s1/chat', '/sessions/s1/terminal']));
  });

  it('"N more need you" swaps the whole session out, terminal and chat under it', async () => {
    const user = userEvent.setup();
    const waiting = { ...claude, sessionId: 'w1', title: 'waits', status: 'approval' } as unknown as Session;
    useSessionStore.setState({ sessions: new Map([['s1', claude], ['w1', waiting]]) });
    show(claude, 'terminal', ['/sessions/s1/chat']);
    await user.click(screen.getByRole('button', { name: /1 more needs you/ }));
    expect(stack()).toEqual(['/sessions', '/sessions/w1/chat']);
  });

  it('opens a file path tapped in the terminal in the Project tab', async () => {
    useUiStore.setState({ pendingFileOpen: null });
    show(claude, 'terminal', ['/sessions/s1/chat']);
    act(() => useUiStore.getState().openFileInProject('src/a.ts', '/w/web'));
    await waitFor(() => expect(stack()).toEqual(['/sessions', '/sessions/s1/project']));
    // Left for the Project tab's browser to open.
    expect(useUiStore.getState().pendingFileOpen).toEqual({ filePath: 'src/a.ts', projectPath: '/w/web' });
  });

  it('opens a file named in the chat in the Project tab', async () => {
    const user = userEvent.setup();
    useUiStore.setState({ pendingFileOpen: null });
    show(claude, 'chat');
    await user.click(screen.getByRole('button', { name: 'chat: open docs/plan.md' }));
    expect(stack()).toEqual(['/sessions', '/sessions/s1/project']);
    // The request the Project tab's browser opens (an absolute path inside the project).
    expect(useUiStore.getState().pendingFileOpen).toEqual({ filePath: '/w/web/docs/plan.md', projectPath: '/w/web' });
  });

  it('leaves a path from another project alone', () => {
    useUiStore.setState({ pendingFileOpen: null });
    show(claude, 'terminal', ['/sessions/s1/chat']);
    act(() => useUiStore.getState().openFileInProject('a.ts', '/elsewhere'));
    expect(stack()).toEqual(['/sessions', '/sessions/s1/chat', '/sessions/s1/terminal']);
  });
});

describe('a plain shell session (no chat)', () => {
  it('shows Terminal · Project · Commands', () => {
    show(shell, 'terminal');
    expect(tabNames()).toEqual(['Terminal', 'Project', 'Commands', 'Notes']);
    expect(screen.getByTestId('terminal').textContent).toBe('sh');
  });

  it('shows its Terminal for a chat path (a selection, an old link)', () => {
    show(shell, 'chat');
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('terminal')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-footer')).toBeNull();
  });

  it('goes back to the list past a chat path left under its terminal', async () => {
    const user = userEvent.setup();
    show(shell, 'terminal', ['/sessions/sh/chat']);
    await user.click(screen.getByRole('button', { name: 'Back to the list' }));
    expect(stack()).toEqual(['/sessions']);
  });

  it('switches to Project and back to Terminal in place', async () => {
    const user = userEvent.setup();
    show(shell, 'terminal');
    await user.click(screen.getByRole('tab', { name: 'Project' }));
    expect(stack()).toEqual(['/sessions', '/sessions/sh/project']);
  });
});

// Dec 29 2026: these agents' prompts were on the Mac all along, but the phone sent "All prompts" to the terminal.
describe('an OpenCode or Antigravity session (no chat, but prompts)', () => {
  const opencode = { ...base, sessionId: 'oc', title: 'oc', cliSource: 'opencode' } as unknown as Session;
  beforeEach(() => useSessionStore.setState({ sessions: new Map([['oc', opencode]]) }));

  it('has a Prompts tab beside its Terminal', async () => {
    show(opencode, 'prompts');
    expect(tabNames()).toEqual(['Terminal', 'Project', 'Prompts', 'Commands', 'Notes']);
    expect(screen.getByRole('tab', { name: 'Prompts' })).toHaveAttribute('aria-selected', 'true');
    expect((await screen.findByTestId('prompts')).textContent).toBe('oc');
  });

  it('"Use again" goes to the Terminal, whose line takes the words', async () => {
    const user = userEvent.setup();
    useComposerDraftStore.setState({ drafts: {} });
    show(opencode, 'prompts');
    await user.click(await screen.findByTestId('prompts'));
    expect(useComposerDraftStore.getState().drafts.oc).toBe('run it again');
    expect(stack()).toEqual(['/sessions', '/sessions/oc/terminal']);
  });
});

// Oct 21 2026: in landscape the conversation got a thin strip between the bar, the tabs and the box.
describe('reading the chat full screen', () => {
  const chrome = () => ({
    tabs: screen.queryByRole('tablist', { name: 'Session view' }) !== null,
    back: screen.queryByRole('button', { name: 'Back to the list' }) !== null,
    footer: screen.queryByTestId('chat-footer') !== null,
  });

  it('hides the bar, the tabs and the reply box; ⤡ or Back brings them back', async () => {
    const user = userEvent.setup();
    show(claude, 'chat');
    expect(chrome()).toEqual({ tabs: true, back: true, footer: true });
    // Nov 13 2026: with the composer, it carries the status and Stop; without it, the chat's strip.
    expect(screen.getByTestId('chat-composer-below')).toHaveTextContent('yes');
    await user.click(screen.getByRole('button', { name: 'Read the chat full screen' }));
    expect(chrome()).toEqual({ tabs: false, back: false, footer: false });
    expect(screen.getByTestId('chat-composer-below')).toHaveTextContent('no');
    expect(screen.getByRole('button', { name: 'chat: open terminal' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'web' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Leave full screen' }));
    expect(chrome()).toEqual({ tabs: true, back: true, footer: true });

    await user.click(screen.getByRole('button', { name: 'Read the chat full screen' }));
    act(() => { closeTopBackLayer(); }); // Android's Back
    expect(chrome()).toEqual({ tabs: true, back: true, footer: true });
  });

  it('is for Chat only', () => {
    show(claude, 'changes');
    expect(screen.queryByRole('button', { name: 'Read the chat full screen' })).toBeNull();
  });

  it('says so on the way out when the session needs you (its card is hidden)', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ sessions: new Map([['s1', { ...claude, status: 'approval' } as Session]]) });
    show(claude, 'chat');
    await user.click(screen.getByRole('button', { name: 'Read the chat full screen' }));
    expect(screen.getByRole('button', { name: 'Leave full screen: web needs you' })).toHaveTextContent('Needs you');
  });
});
