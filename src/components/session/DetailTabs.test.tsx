import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';

import DetailTabs from './DetailTabs';
import { saveBrowserUrl } from '@/lib/browserUrl';
import { useSessionStore } from '@/stores/sessionStore';
import { useNotesStore } from '@/stores/notesStore';
import { useQueueStore } from '@/stores/queueStore';

// Dec 16 2026: a tab's layouts and its own-window action sit in one menu, opened from the tab's layout icon.
function openLayout(tab: 'project' | 'browser') {
  const trigger = document.querySelector(`[data-tab="${tab}"] [aria-haspopup="menu"]`) as HTMLElement;
  fireEvent.click(trigger);
}
function pickLayout(tab: 'project' | 'browser', name: string) {
  openLayout(tab);
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

/**
 * Opens a tab by its label (Dec 11 2026): from the strip, or from the ⋯ menu where COMMANDS, AI POPUPS and an idle
 * AGENTS wait while closed.
 */
function openTab(label: string): void {
  const inStrip = Array.from(document.querySelectorAll('[data-tab-strip] [data-tab]')).find((el) => el.textContent?.startsWith(label));
  if (inStrip) { fireEvent.click(inStrip); return; }
  fireEvent.click(screen.getByRole('button', { name: 'More tabs' }));
  fireEvent.click(screen.getByRole('menuitem', { name: label }));
}

describe('DetailTabs', () => {
  const defaultProps = {
    terminalContent: <div>Terminal Content</div>,
    promptsContent: <div>Prompts Content</div>,
    aiPopupsContent: <div>AI Popups Content</div>,
    projectContent: <div>Project Content</div>,
  };

  beforeEach(() => {
    // Clear localStorage before each test so default tab is 'terminal'
    try { localStorage.removeItem('active-tab'); } catch { /* ignore */ }
  });

  it('shows TERMINAL, CONVERSATION and PROJECT, with COMMANDS, AI POPUPS and AGENTS under ⋯ (Dec 11 2026)', () => {
    render(<DetailTabs {...defaultProps} />);
    const strip = Array.from(document.querySelectorAll('[data-tab-strip] [data-tab]')).map((el) => (el as HTMLElement).dataset.tab);
    expect(strip).toEqual(['terminal', 'conversation', 'project']);
    fireEvent.click(screen.getByRole('button', { name: 'More tabs' }));
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['COMMANDS', 'AI POPUPS', 'AGENTS']);
    // NOTES left the desktop tabs (Nov 18 2026); the phone's Info › Notes keeps them.
    expect(screen.queryByText('NOTES')).toBeNull();
  });

  it('shows terminal content by default', () => {
    render(<DetailTabs {...defaultProps} />);
    expect(screen.getByText('Terminal Content')).toBeInTheDocument();
  });

  it('switches to conversation tab on click', () => {
    render(<DetailTabs {...defaultProps} />);
    fireEvent.click(screen.getByText('CONVERSATION'));
    expect(screen.getByText('Prompts Content')).toBeInTheDocument();
  });

  it('switches to AI popups tab on click', () => {
    render(<DetailTabs {...defaultProps} />);
    openTab('AI POPUPS');
    expect(screen.getByText('AI Popups Content')).toBeInTheDocument();
  });

  it('calls onTabChange callback when tab changes', () => {
    const onTabChange = vi.fn();
    render(<DetailTabs {...defaultProps} onTabChange={onTabChange} />);
    openTab('AI POPUPS');
    expect(onTabChange).toHaveBeenCalledWith('aiPopups');
  });

  it('persists active tab to localStorage', () => {
    render(<DetailTabs {...defaultProps} />);
    openTab('AI POPUPS');
    expect(localStorage.getItem('active-tab')).toBe('aiPopups');
  });

  it('restores active tab from localStorage', () => {
    localStorage.setItem('active-tab', 'aiPopups');
    render(<DetailTabs {...defaultProps} />);
    expect(screen.getByText('AI Popups Content')).toBeInTheDocument();
  });

  it('a stored NOTES tab (removed Nov 18 2026) opens TERMINAL instead', () => {
    localStorage.setItem('active-tab', 'notes');
    render(<DetailTabs {...defaultProps} />);
    expect(screen.getByText('Terminal Content')).toBeInTheDocument();
  });
});

describe('DetailTabs — open Project in a native window', () => {
  const defaultProps = {
    terminalContent: <div>Terminal Content</div>,
    promptsContent: <div>Prompts Content</div>,
    aiPopupsContent: <div>AI Popups Content</div>,
    projectContent: <div>Project Content</div>,
  };
  const seedSession = (projectPath?: string) => {
    useSessionStore.setState({
      sessions: new Map([['s1', { id: 's1', projectPath } as never]]),
    });
  };
  beforeEach(() => { try { localStorage.clear(); } catch { /* ignore */ } });
  afterEach(() => {
    useSessionStore.setState({ sessions: new Map() });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('detaches BROWSER: the session\'s saved page opens in its own window (Dec 14 2026)', () => {
    const openBrowserWindow = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('electronAPI', { openBrowserWindow });
    saveBrowserUrl('s1', 'http://localhost:5173/');
    render(<DetailTabs {...defaultProps} browserContent={<div>Browser Content</div>} sessionId="s1" />);
    pickLayout('browser', 'Detach Browser into its own window');
    expect(openBrowserWindow).toHaveBeenCalledWith({ url: 'http://localhost:5173/' });
    localStorage.removeItem('browser-url:s1');
  });

  it('detaching BROWSER with no page yet shows the Browser tab instead', () => {
    const openBrowserWindow = vi.fn();
    vi.stubGlobal('electronAPI', { openBrowserWindow });
    localStorage.removeItem('browser-url:s2');
    render(<DetailTabs {...defaultProps} browserContent={<div>Browser Content</div>} sessionId="s2" />);
    expect(localStorage.getItem('active-tab')).not.toBe('browser');
    pickLayout('browser', 'Detach Browser into its own window');
    expect(openBrowserWindow).not.toHaveBeenCalled();
    expect(localStorage.getItem('active-tab')).toBe('browser');
  });

  it('offers no BROWSER detach outside the desktop app', () => {
    vi.stubGlobal('electronAPI', undefined);
    render(<DetailTabs {...defaultProps} browserContent={<div>Browser Content</div>} sessionId="s1" />);
    openLayout('browser');
    expect(screen.getByRole('menuitem', { name: 'Side by side with Terminal' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Detach Browser into its own window' })).toBeNull();
  });

  it('opens the native project window (Electron) with the session path', () => {
    seedSession('/Users/me/proj');
    const openProjectWindow = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('electronAPI', { openProjectWindow });

    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    pickLayout('project', 'Detach Project into its own window');

    expect(openProjectWindow).toHaveBeenCalledWith({ path: '/Users/me/proj', label: 'Project' });
  });

  it('falls back to window.open on the /project-browser route in the browser', () => {
    seedSession('/Users/me/proj');
    vi.stubGlobal('electronAPI', undefined);
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    pickLayout('project', 'Detach Project into its own window');

    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining('/project-browser?path='),
      'aasc-project-_Users_me_proj',
      // The third argument is required: a features string is what forces the
      // browser to open a real separate WINDOW (draggable to another monitor)
      // rather than a new tab. Its width/height derive from
      // window.screen.avail*, which jsdom reports as 0, so assert on the shape
      // rather than the numbers.
      expect.stringContaining('popup'),
    );
  });

  it('never falls back to window.open under Electron with a stale preload', () => {
    // The Electron shell routes anything it cannot place to the system browser,
    // so a window.open here would pop Chrome open on localhost — the exact bug
    // this guard exists to prevent. A preload missing openProjectWindow is a
    // build problem; do nothing rather than leave the app.
    seedSession('/Users/me/proj');
    vi.stubGlobal('electronAPI', { getPort: vi.fn() });
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    pickLayout('project', 'Detach Project into its own window');

    expect(openSpy).not.toHaveBeenCalled();
  });

  const seedDockedFile = () => localStorage.setItem(
    'agent-manager:file-tabs:s1:default',
    JSON.stringify({ tabs: [{ path: 'src/app.ts', name: 'app.ts' }], active: 'src/app.ts' }),
  );

  it('takes the file open in the docked tab to the new window and to an open one', () => {
    seedSession('/Users/me/proj');
    seedDockedFile();
    const openProjectWindow = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('electronAPI', { openProjectWindow });
    const posted: unknown[] = [];
    const listener = new BroadcastChannel('aasc-project-popout');
    listener.onmessage = (e) => posted.push(e.data);

    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    pickLayout('project', 'Detach Project into its own window');

    expect(openProjectWindow).toHaveBeenCalledWith({ path: '/Users/me/proj', file: 'src/app.ts', label: 'Project' });
    return vi.waitFor(() => {
      expect(posted).toEqual([{ projectPath: '/Users/me/proj', file: 'src/app.ts' }]);
    }).finally(() => listener.close());
  });

  it('puts the docked file in the browser fallback URL', () => {
    seedSession('/Users/me/proj');
    seedDockedFile();
    vi.stubGlobal('electronAPI', undefined);
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    pickLayout('project', 'Detach Project into its own window');

    expect(openSpy.mock.calls[0][0]).toBe('/project-browser?path=%2FUsers%2Fme%2Fproj&file=src%2Fapp.ts');
  });

  it('is a no-op when the session has no project path', () => {
    seedSession(undefined);
    const openProjectWindow = vi.fn();
    vi.stubGlobal('electronAPI', { openProjectWindow });
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    pickLayout('project', 'Detach Project into its own window');

    expect(openProjectWindow).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });
});

describe('DetailTabs — QUEUE count badge', () => {
  const defaultProps = {
    terminalContent: <div>Terminal Content</div>,
    promptsContent: <div>Prompts Content</div>,
    aiPopupsContent: <div>AI Popups Content</div>,
    projectContent: <div>Project Content</div>,
  };

  const seedQueue = (sessionId: string, count: number) => {
    useQueueStore.setState({
      queues: new Map([[sessionId, Array.from({ length: count }, (_, i) => ({
        id: i + 1, sessionId, text: `p${i}`, position: i, createdAt: i,
      }))]]),
    });
  };

  beforeEach(() => {
    try { localStorage.clear(); } catch { /* ignore */ }
    useNotesStore.setState({ notes: new Map() });
    useQueueStore.setState({ queues: new Map() });
    // The tab bar warms the notes cache on mount; keep it off the network and
    // make it a no-op so it can't clobber seeded state mid-assertion.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
  });

  afterEach(() => {
    useNotesStore.setState({ notes: new Map() });
    useQueueStore.setState({ queues: new Map() });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('has no QUEUE tab: the queue is the area under the terminal (Dec 2 2026)', () => {
    seedQueue('s1', 2);
    localStorage.setItem('active-tab', 'queue');
    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    expect(document.querySelector('[data-tab="queue"]')).toBeNull();
    expect(screen.queryByText('QUEUE')).toBeNull();
    // A saved choice of it shows the terminal.
    expect(document.querySelector('[data-tab="terminal"]')?.className).toMatch(/active/);
  });

  it('no longer fetches notes: there is no NOTES tab to badge', () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(url);
      return { ok: true, json: async () => [] };
    }));

    render(<DetailTabs {...defaultProps} sessionId="s1" />);

    expect(urls.some((u) => u.includes('/notes'))).toBe(false);
  });
});

describe('DetailTabs — AGENTS tab', () => {
  const defaultProps = {
    terminalContent: <div>Terminal Content</div>,
    promptsContent: <div>Prompts Content</div>,
    aiPopupsContent: <div>AI Popups Content</div>,
    projectContent: <div>Project Content</div>,
    agentsContent: <div>Agents Content</div>,
  };

  const run = (agentId: string, status: 'working' | 'done') => ({
    agentId, agentType: 'Explore', description: null, status, startedAt: 1, endedAt: status === 'done' ? 2 : null,
    lastActivityAt: 1, toolCount: 0, currentTool: null, currentTarget: null,
  });

  const seedSession = (subagents: ReturnType<typeof run>[]) => {
    useSessionStore.setState({
      sessions: new Map([['s1', { sessionId: 's1', status: 'working', subagents } as never]]),
    });
  };

  beforeEach(() => {
    try { localStorage.clear(); } catch { /* ignore */ }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
  });

  afterEach(() => {
    useSessionStore.setState({ sessions: new Map() });
    vi.unstubAllGlobals();
  });

  it('shows the AGENTS tab content when clicked', () => {
    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    openTab('AGENTS');
    expect(screen.getByText('Agents Content')).toBeInTheDocument();
  });

  it('badges AGENTS with the agents working right now, not the finished ones', () => {
    seedSession([run('a', 'working'), run('b', 'working'), run('c', 'done')]);
    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    expect(document.querySelector('[data-tab="agents"]')?.textContent).toBe('AGENTS2');
    expect(screen.getByLabelText('2 agents working or waiting on you')).toBeInTheDocument();
  });

  it('moves under ⋯ with no chip when no agent is working (Dec 11 2026)', () => {
    seedSession([run('c', 'done')]);
    render(<DetailTabs {...defaultProps} sessionId="s1" />);
    expect(document.querySelector('[data-tab="agents"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More tabs' }));
    expect(screen.getByRole('menuitem', { name: 'AGENTS' })).toBeInTheDocument();
  });
});

describe('DetailTabs — active tab stays in view', () => {
  const props = {
    terminalContent: <div />, promptsContent: <div />, aiPopupsContent: <div />, projectContent: <div />,
    agentsContent: <div>Agents Content</div>,
  };

  afterEach(() => {
    vi.restoreAllMocks();
    try { localStorage.clear(); } catch { /* ignore */ }
  });

  it('scrolls the tab strip so a tab past its right edge is visible', () => {
    // The strip is 600px wide; AGENTS sits at 640–720px, past its edge.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 30, width: right - left, height: 30, x: left, y: 0, toJSON: () => ({}) });
      if (this.dataset.tab === 'agents') return rect(640, 720) as DOMRect;
      if (this.dataset.tabStrip !== undefined) return rect(0, 600) as DOMRect;
      return rect(0, 0) as DOMRect;
    });
    try { localStorage.setItem('active-tab', 'agents'); } catch { /* ignore */ }
    render(<DetailTabs {...props} sessionId="s1" />);
    const strip = document.querySelector('[data-tab-strip]') as HTMLElement;
    expect(strip.scrollLeft).toBe(120);
  });
});

/**
 * The ACTIVITY tab (server/mcp): a central session's log of what it did. It is the last tab, and only a central
 * has it: DetailPanel passes `activityContent` for a central session (when this window may drive centrals) and
 * nothing for every other session, whose tab strip stays the eight it always had.
 */
describe('DetailTabs — the ACTIVITY tab of a central session', () => {
  const baseProps = {
    terminalContent: <div>Terminal Content</div>,
    promptsContent: <div>Prompts Content</div>,
    aiPopupsContent: <div>AI Popups Content</div>,
    projectContent: <div>Project Content</div>,
    agentsContent: <div>Agents Content</div>,
  };
  const withActivity = { ...baseProps, activityContent: <div>Activity Content</div> };
  const tabIds = () => Array.from(document.querySelectorAll('[data-tab-strip] [data-tab]')).map((el) => (el as HTMLElement).dataset.tab);

  beforeEach(() => {
    try { localStorage.clear(); } catch { /* ignore */ }
  });
  afterEach(() => {
    try { localStorage.clear(); } catch { /* ignore */ }
  });

  it('is not a tab for a session that is no central: the strip stays as it was', () => {
    render(<DetailTabs {...baseProps} />);

    expect(tabIds()).toEqual(['terminal', 'conversation', 'project']);
    expect(screen.queryByText('ACTIVITY')).toBeNull();
  });

  it('is the last tab, after AGENTS, when the panel gives it content', () => {
    render(<DetailTabs {...withActivity} />);

    expect(tabIds()).toEqual(['terminal', 'conversation', 'project', 'activity']);
    expect(screen.getByText('ACTIVITY')).toBeInTheDocument();
  });

  it('shows its content on click, and remembers it as the open tab', () => {
    render(<DetailTabs {...withActivity} />);

    fireEvent.click(screen.getByText('ACTIVITY'));

    expect(screen.getByText('Activity Content')).toBeInTheDocument();
    expect(localStorage.getItem('active-tab')).toBe('activity');
  });

  it('tells the panel which tab opened', () => {
    const onTabChange = vi.fn();
    render(<DetailTabs {...withActivity} onTabChange={onTabChange} />);

    fireEvent.click(screen.getByText('ACTIVITY'));

    expect(onTabChange).toHaveBeenCalledWith('activity');
  });

  it('marks it the active tab when it is open, and no other', () => {
    render(<DetailTabs {...withActivity} />);

    fireEvent.click(screen.getByText('ACTIVITY'));

    const active = Array.from(document.querySelectorAll('[data-tab-strip] [data-tab]'))
      .filter((el) => el.className.includes('active'))
      .map((el) => (el as HTMLElement).dataset.tab);
    expect(active).toEqual(['activity']);
  });

  it('opens on it when it was the open tab and the session is a central', () => {
    localStorage.setItem('active-tab', 'activity');

    render(<DetailTabs {...withActivity} />);

    // The terminal stays mounted under its hidden wrapper (to keep xterm's scroll), so it is the open tab that tells.
    expect(screen.getByText('Activity Content')).toBeInTheDocument();
    expect(document.querySelector('[data-tab="activity"]')?.className).toContain('active');
    expect(document.querySelector('[data-tab="terminal"]')?.className).not.toContain('active');
  });

  it('falls back to the terminal, not a blank panel, when the open tab was ACTIVITY and this session has none', () => {
    localStorage.setItem('active-tab', 'activity');

    render(<DetailTabs {...baseProps} />);

    expect(screen.getByText('Terminal Content')).toBeInTheDocument();
    const active = Array.from(document.querySelectorAll('[data-tab-strip] [data-tab]'))
      .filter((el) => el.className.includes('active'))
      .map((el) => (el as HTMLElement).dataset.tab);
    expect(active).toEqual(['terminal']);
  });

  it('goes back to ACTIVITY when the selected session is a central again (the choice was kept)', () => {
    localStorage.setItem('active-tab', 'activity');
    const { rerender } = render(<DetailTabs {...baseProps} />);
    expect(screen.getByText('Terminal Content')).toBeInTheDocument();

    rerender(<DetailTabs {...withActivity} />);

    expect(screen.getByText('Activity Content')).toBeInTheDocument();
  });

  it('leaves the other tabs as they were', () => {
    render(<DetailTabs {...withActivity} />);

    openTab('AI POPUPS');
    expect(screen.getByText('AI Popups Content')).toBeInTheDocument();
    openTab('AGENTS');
    expect(screen.getByText('Agents Content')).toBeInTheDocument();
    expect(screen.queryByText('Activity Content')).toBeNull();
  });
});

describe('DetailTabs — CALL tab (Dec 3 2026)', () => {
  const props = {
    terminalContent: <div>Terminal Content</div>,
    promptsContent: <div>Prompts Content</div>,
    projectContent: <div>Project Content</div>,
  };

  beforeEach(() => {
    try { localStorage.removeItem('active-tab'); } catch { /* ignore */ }
  });

  it('is there only for the session in a call, last in the row, with a dot while live', () => {
    const { rerender } = render(<DetailTabs {...props} />);
    expect(screen.queryByText('CALL')).toBeNull();
    rerender(<DetailTabs {...props} callContent={<div>Call Content</div>} callLive />);
    const strip = document.querySelector('[data-tab-strip]')!;
    const ids = Array.from(strip.querySelectorAll('[data-tab]')).map((b) => b.getAttribute('data-tab'));
    expect(ids[ids.length - 1]).toBe('call');
    expect(screen.getByLabelText('Call live')).toBeInTheDocument();
    fireEvent.click(screen.getByText('CALL'));
    expect(screen.getByText('Call Content')).toBeInTheDocument();
    rerender(<DetailTabs {...props} callContent={<div>Call Content</div>} callLive={false} />);
    expect(screen.queryByLabelText('Call live')).toBeNull();
  });

  it('is never saved as the remembered tab, so a later call does not open on it', () => {
    localStorage.setItem('active-tab', 'conversation');
    render(<DetailTabs {...props} callContent={<div>Call Content</div>} />);
    fireEvent.click(screen.getByText('CALL'));
    expect(localStorage.getItem('active-tab')).toBe('conversation');
  });

  it('falls back to the terminal once the call is gone', () => {
    const { rerender } = render(<DetailTabs {...props} callContent={<div>Call Content</div>} />);
    fireEvent.click(screen.getByText('CALL'));
    rerender(<DetailTabs {...props} />);
    expect(screen.queryByText('Call Content')).toBeNull();
    expect(screen.getByText('Terminal Content')).toBeVisible();
  });
});

describe('DetailTabs: BROWSER tab (Dec 8 2026)', () => {
  const props = {
    terminalContent: <div>Terminal Content</div>,
    promptsContent: <div>Prompts Content</div>,
    projectContent: <div>Project Content</div>,
    sessionId: 's1',
  };
  beforeEach(() => {
    try { localStorage.clear(); } catch { /* ignore */ }
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
  });

  const tabIds = () => Array.from(document.querySelectorAll('[data-tab]')).map((el) => el.getAttribute('data-tab'));

  it('is there only when the panel gives it content, right after PROJECT', () => {
    const { unmount } = render(<DetailTabs {...props} />);
    expect(tabIds()).not.toContain('browser');
    unmount();
    render(<DetailTabs {...props} browserContent={<div>Browser Content</div>} />);
    expect(tabIds().slice(0, 4)).toEqual(['terminal', 'conversation', 'project', 'browser']);
    fireEvent.click(screen.getByText('BROWSER'));
    expect(screen.getByText('Browser Content')).toBeInTheDocument();
  });

  it('the split pairs TERMINAL with the BROWSER once it was opened, and PROJECT again when that is opened', () => {
    render(<DetailTabs {...props} browserContent={<div>Browser Content</div>} />);
    fireEvent.click(screen.getByText('BROWSER'));
    pickLayout('browser', 'Side by side with Terminal');
    expect(screen.getByText('Terminal Content')).toBeInTheDocument();
    expect(screen.getByText('Browser Content')).toBeInTheDocument();
    expect(localStorage.getItem('split-pair:s1')).toBe('browser');

    // On PROJECT the merge icon moves the split there instead of ending it.
    pickLayout('project', 'Side by side with Terminal');
    expect(localStorage.getItem('split-pair:s1')).toBe('project');
    expect(screen.getByText('Project Content')).toBeInTheDocument();
    // BROWSER stays mounted (hidden) once opened, so its page isn't reloaded: exactly one copy.
    expect(screen.getAllByText('Browser Content')).toHaveLength(1);
    expect(localStorage.getItem('split-terminal-project:s1')).toBe('1');
  });

  it('PROJECT keeps its state (an unsaved draft) through split toggles and pair changes', () => {
    function Draft() {
      const [text, setText] = useState('');
      return <textarea aria-label="draft" value={text} onChange={(e) => setText(e.target.value)} />;
    }
    render(<DetailTabs {...props} projectContent={<Draft />} browserContent={<div>Browser Content</div>} />);
    fireEvent.click(screen.getByText('PROJECT'));
    fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'unsaved' } });
    pickLayout('project', 'Side by side with Terminal'); // split on, PROJECT in it
    expect((screen.getByLabelText('draft') as HTMLTextAreaElement).value).toBe('unsaved');
    fireEvent.click(screen.getByText('BROWSER')); // BROWSER takes the split
    pickLayout('browser', 'Side by side with Terminal'); // split off
    fireEvent.click(screen.getByText('PROJECT'));
    expect((screen.getByLabelText('draft') as HTMLTextAreaElement).value).toBe('unsaved');
    expect(screen.getAllByLabelText('draft')).toHaveLength(1);
  });

  it('only PROJECT has the detach-into-a-window icon', () => {
    render(<DetailTabs {...props} browserContent={<div>Browser Content</div>} />);
    openLayout('browser');
    expect(screen.queryByRole('menuitem', { name: 'Detach Project into its own window' })).toBeNull();
  });

  it('gathers each tab\'s layouts into one menu: no inline layout icons, the current layout marked (Dec 16 2026)', () => {
    render(<DetailTabs {...props} browserContent={<div>Browser Content</div>} />);
    const projectTab = document.querySelector('[data-tab="project"]')!;
    expect(projectTab.querySelector('[aria-label="Merge with Terminal"]')).toBeNull();
    expect(projectTab.querySelectorAll('[role="button"]')).toHaveLength(1);
    pickLayout('project', 'Side by side with Terminal');
    openLayout('project');
    const menu = screen.getByRole('menu', { name: 'Project layout' });
    expect(menu.parentElement).toBe(document.body);
    expect(within(menu).getByRole('menuitem', { name: 'Side by side with Terminal' })).toHaveAttribute('aria-current', 'true');
    expect(within(menu).getByRole('menuitem', { name: 'Stack over Terminal' })).not.toHaveAttribute('aria-current');
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
