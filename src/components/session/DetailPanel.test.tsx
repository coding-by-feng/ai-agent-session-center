import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';

import DetailPanel from './DetailPanel';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import type { Session } from '@/types';

// Mock sub-components to isolate DetailPanel tests
vi.mock('@/components/ui/ResizablePanel', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="resizable-panel">{children}</div>
  ),
}));

vi.mock('@/lib/robot3DGeometry', () => ({
  PALETTE: ['#00f0ff', '#ff00aa', '#a855f7', '#00ff88'],
}));

vi.mock('@/lib/robot3DModels', () => ({
  getModelLabel: (type: string) => type.charAt(0).toUpperCase() + type.slice(1),
}));

vi.mock('@/lib/robotStateMap', () => ({
  sessionStatusToRobotState: (status: string) => status === 'ended' ? 'offline' : status,
}));

vi.mock('./DetailTabs', () => ({
  default: ({
    terminalContent,
    promptsContent,
    notesContent,
    commandsContent,
  }: Record<string, React.ReactNode>) => (
    <div data-testid="detail-tabs">
      <div data-testid="terminal-tab">{terminalContent}</div>
      <div data-testid="commands-tab">{commandsContent}</div>
      <div data-testid="prompts-tab">{promptsContent}</div>
      <div data-testid="notes-tab">{notesContent}</div>
    </div>
  ),
}));

vi.mock('./ConversationView', () => ({
  default: ({ prompts }: { prompts: unknown[] }) => (
    <div data-testid="conversation-view">Prompts: {prompts.length}</div>
  ),
}));

vi.mock('./AiPopupHistory', () => ({
  default: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="ai-popup-history">AI popups for {sessionId}</div>
  ),
}));

vi.mock('./NotesTab', () => ({
  default: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="notes-tab-inner">Notes for {sessionId}</div>
  ),
}));

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    sessionId: 'sess-1',
    status: 'working',
    animationState: 'Running',
    emote: null,
    projectName: 'test-project',
    projectPath: '/tmp/test-project',
    title: 'My Task Title',
    source: 'ssh',
    model: 'claude-sonnet',
    startedAt: Date.now() - 120_000,
    lastActivityAt: Date.now(),
    endedAt: null,
    currentPrompt: '',
    promptHistory: [
      { text: 'First prompt', timestamp: Date.now() - 60000 },
      { text: 'Second prompt', timestamp: Date.now() },
    ],
    toolUsage: {},
    totalToolCalls: 0,
    toolLog: [],
    responseLog: [],
    events: [],
    pendingTool: null,
    waitingDetail: null,
    subagentCount: 0,
    terminalId: null,
    cachedPid: null,
    archived: 0,
    queueCount: 0,
    ...overrides,
  };
}

describe('DetailPanel', () => {
  beforeEach(() => {
    useSessionStore.setState({
      sessions: new Map(),
      selectedSessionId: null,
    });
  });

  it('renders nothing when no session is selected', () => {
    const { container } = render(<DetailPanel />);
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when selected session does not exist', () => {
    useSessionStore.setState({ selectedSessionId: 'nonexistent' });
    const { container } = render(<DetailPanel />);
    expect(container.innerHTML).toBe('');
  });

  // A session launched without "Commands Terminal" used to get a blank COMMANDS tab (Nov 10 2026).
  it('offers to open the COMMANDS shell for a session started without one', () => {
    useSessionStore.setState({ sessions: new Map([['sess-1', makeSession()]]), selectedSessionId: 'sess-1' });
    render(<DetailPanel />);
    expect(screen.getByTestId('commands-tab')).toHaveTextContent('No terminal connected');
    expect(screen.getByRole('button', { name: 'CONNECT TERMINAL' })).toBeInTheDocument();
  });

  it('renders panel when session is selected', () => {
    const session = makeSession();
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    const { container } = render(<DetailPanel />);
    // Scoped to the header: the selected session is also listed as a card in
    // the session strip, so its name appears twice on the panel.
    expect(container.querySelector('[class*="switcherProject"]')).toHaveTextContent('test-project');
  });

  it('displays session title', () => {
    const session = makeSession({ title: 'Build the feature' });
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    const { container } = render(<DetailPanel />);
    // Header, not the strip — see 'renders panel when session is selected'.
    expect(container.querySelector('[class*="switcherNameText"]')).toHaveTextContent('Build the feature');
  });

  it('displays status badge', () => {
    const session = makeSession({ status: 'approval' });
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    render(<DetailPanel />);
    // The shared StatusBadge (AASC-11): the LIVE card's words, glyph in the status colour.
    const badge = screen.getByText('Approval needed', { selector: 'span[data-status] > span' }).closest('[data-status]');
    // The compact switcher also shows the state beside the activity time.
    expect(screen.getAllByText('Approval needed', { selector: 'button[data-status] [aria-hidden="true"] > span' }).length).toBeGreaterThan(0);
    expect(badge).toHaveAttribute('data-status', 'approval');
    expect(badge?.querySelector('svg')).not.toBeNull();
  });

  it('displays model name', () => {
    const session = makeSession({ model: 'claude-opus' });
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    render(<DetailPanel />);
    expect(screen.getByText('claude-opus')).toBeInTheDocument();
  });

  it('renders detail tabs', () => {
    const session = makeSession();
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    render(<DetailPanel />);
    expect(screen.getByTestId('detail-tabs')).toBeInTheDocument();
  });

  it('passes prompt history to prompts tab', () => {
    const session = makeSession();
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    render(<DetailPanel />);
    expect(screen.getByText('Prompts: 2')).toBeInTheDocument();
  });

  // The header's 2D character-model badge (#55) was removed — the panel header is
  // now the SessionSwitcher bar, which shows the title, label and remark instead.
  // `characterModel` is still session state, but it is only rendered by the 3D
  // scene now, so coverage belongs with SessionRobot rather than here.

  // The header's close affordance became MINIMIZE. It sets detailPanelMinimized
  // and deliberately KEEPS the session selected so scroll position and tab state
  // survive — the same rationale as the Escape-key test below. It no longer
  // deselects, so asserting selectedSessionId === null tested removed behaviour.
  it('minimizes on the header minimize button, keeping the session selected', () => {
    const session = makeSession();
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    render(<DetailPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Minimize session panel' }));
    expect(useUiStore.getState().detailPanelMinimized).toBe(true);
    expect(useSessionStore.getState().selectedSessionId).toBe('sess-1');
  });

  // A dialog opened over the board while the panel is minimized (a LIVE card's
  // kill, Oct 23 2026): its Escape closes the dialog — the app's shortcut
  // handler, registered first in App — and must not also bring the panel back.
  it('an Escape that closes a dialog does not also restore the minimized panel', () => {
    useSessionStore.setState({ sessions: new Map([['sess-1', makeSession()]]), selectedSessionId: 'sess-1' });
    const closeOpenDialog = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && useUiStore.getState().activeModal) useUiStore.getState().closeModal();
    };
    window.addEventListener('keydown', closeOpenDialog);
    try {
      render(<DetailPanel />);
      act(() => useUiStore.setState({ detailPanelMinimized: true, activeModal: 'session-kill-confirm' }));
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(useUiStore.getState().activeModal).toBeNull();
      expect(useUiStore.getState().detailPanelMinimized).toBe(true);
      // with no dialog open, Escape still restores it
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(useUiStore.getState().detailPanelMinimized).toBe(false);
    } finally {
      window.removeEventListener('keydown', closeOpenDialog);
      useUiStore.setState({ detailPanelMinimized: false, activeModal: null });
    }
  });

  it('does not deselect on Escape key (preserves scroll position)', () => {
    const session = makeSession();
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    render(<DetailPanel />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useSessionStore.getState().selectedSessionId).toBe('sess-1');
  });

  // NOTES left the desktop tabs (Nov 18 2026): the panel no longer hands DetailTabs any notes.
  // The NotesTab mock stays so a regression would render its text and fail here.
  it('passes no notes tab', async () => {
    const session = makeSession();
    useSessionStore.setState({
      sessions: new Map([['sess-1', session]]),
      selectedSessionId: 'sess-1',
    });
    render(<DetailPanel />);
    await screen.findByTestId('detail-tabs');
    expect(screen.getByTestId('notes-tab')).toBeEmptyDOMElement();
    expect(screen.queryByText('Notes for sess-1')).toBeNull();
  });

  // The queue strip under the terminal sits in a row with its own dragged height.
  // Collapsing the queue has to give that height back to the terminal: before, the
  // row kept it and the header sat over ~220px of nothing.
  describe('terminal / queue split', () => {
    const DIVIDER = { name: 'Resize queue area' };
    const queueRow = () =>
      screen.getByTestId('terminal-tab').querySelector('[class*="bottomRow"]') as HTMLElement;
    const open = () => {
      useSessionStore.setState({ sessions: new Map([['sess-1', makeSession()]]), selectedSessionId: 'sess-1' });
      render(<DetailPanel />);
    };

    it('expanded: the divider is there and the row keeps its dragged height', () => {
      useUiStore.setState({ queuePanelCollapsed: false });
      open();
      expect(screen.getByRole('separator', DIVIDER)).toBeInTheDocument();
      expect(queueRow().style.height).toMatch(/^\d+px$/);
    });

    it('collapsed: no divider, and the row is only as tall as the queue header', () => {
      useUiStore.setState({ queuePanelCollapsed: true });
      open();
      expect(screen.queryByRole('separator', DIVIDER)).toBeNull();
      expect(queueRow().style.height).toBe('');
    });

    it('gives the height back the moment the queue collapses, and takes it again on expand', () => {
      useUiStore.setState({ queuePanelCollapsed: false });
      open();
      const dragged = queueRow().style.height;
      fireEvent.click(screen.getByRole('button', { name: 'Collapse the queue' }));
      expect(screen.queryByRole('separator', DIVIDER)).toBeNull();
      expect(queueRow().style.height).toBe('');
      fireEvent.click(screen.getByRole('button', { name: 'Expand the queue' }));
      expect(screen.getByRole('separator', DIVIDER)).toBeInTheDocument();
      expect(queueRow().style.height).toBe(dragged);
    });
  });
});

// A phone never shows this panel (it has the phone app, AASC-48): the session
// strip is always there, and there is no Sessions drawer.
describe('DetailPanel session strip', () => {
  beforeEach(() => {
    useSessionStore.setState({
      sessions: new Map([
        ['sess-1', makeSession()],
        ['sess-2', makeSession({ sessionId: 'sess-2', title: 'Other task', status: 'idle' })],
      ]),
      selectedSessionId: 'sess-1',
    });
  });

  it('shows the strip, and no Sessions drawer button', () => {
    const { container } = render(<DetailPanel />);
    expect(container.querySelector('[class*="sessionTabStrip"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Sessions/ })).toBeNull();
  });
});
