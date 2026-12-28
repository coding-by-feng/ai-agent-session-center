// PhoneAppFrame.test.tsx — the phone app's frame (AASC-38/39), on the real
// browser history (jsdom): tabs and their stacks, the Inbox badge, back through
// history, the tab bar hiding on a session, old ?session= links, the selection
// bridge for today's views, "N more need you ›", and the body-scoped tokens.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';

// The Terminal segment (AASC-45) draws xterm itself; here only which terminal it shows matters.
vi.mock('@/components/mobile/screens/SessionTerminal', () => ({
  default: ({ session }: { session: { terminalId: string | null } }) => <div data-testid="terminal-container">{session.terminalId}</div>,
}));
vi.mock('@/routes/QueueView', () => ({ default: () => <div data-testid="queue-view" /> }));
vi.mock('@/components/modals/NewSessionModal', () => ({ default: () => null }));
vi.mock('@/components/modals/GlobalSearchModal', () => ({ default: () => null }));
vi.mock('@/components/session/FloatingTerminalRoot', () => ({ default: () => null }));
vi.mock('@/components/session/FileOpenChooser', () => ({ default: () => null }));

import PhoneAppFrame from './PhoneAppFrame';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { PHONE_NAV_KEY, usePhoneNavStore } from '@/stores/phoneNavStore';
import { resetPhoneAppearanceForTest, setPhoneTextScale } from '@/lib/chat/phoneAppearance';
import { PHONE_PALETTES, PHONE_SCHEME_ATTR } from '@/lib/phoneThemes';
import { useSettingsStore } from '@/stores/settingsStore';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { usePhoneConfirmStore } from '@/stores/phoneConfirmStore';
import { useAttentionStore } from '@/stores/attentionStore';
import { PHONE_SPLIT_MEDIA_QUERY } from '@/lib/platform';

function session(id: string, title: string, status: string, extra: Partial<Session> = {}): Session {
  return {
    sessionId: id, title, status, projectName: 'agent-manager', cliSource: 'claude', model: 'claude-opus-5-5',
    lastActivityAt: 1, terminalId: `term-${id}`, source: 'ssh', events: [], promptHistory: [], toolLog: [],
    ...extra,
  } as unknown as Session;
}

const fixtures = () => new Map([
  ['s1', session('s1', 'Approve me', 'approval', { pendingTool: 'Bash', pendingToolDetail: 'npm test', lastActivityAt: 1 })],
  ['s2', session('s2', 'Working one', 'working', { lastActivityAt: 5 })],
  ['s3', session('s3', 'Question', 'input', { lastActivityAt: 2 })],
  ['s4', session('s4', 'Idle one', 'idle', { lastActivityAt: 3 })],
]);

function goTo(url: string) {
  window.history.replaceState(null, '', url);
}

beforeEach(() => {
  goTo('/');
  localStorage.removeItem(PHONE_NAV_KEY);
  useSessionStore.setState({ sessions: fixtures(), selectedSessionId: null });
  useWsStore.setState({ snapshotReceived: true, connected: true, hiddenCount: 0 });
  usePhoneConfirmStore.setState({ confirms: [] });
  useAttentionStore.setState({ alerts: [] });
});

const tabButton = (name: RegExp | string) => within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name });

describe('PhoneAppFrame', () => {
  it('opens on Sessions, the waiting sessions first, with the Inbox badge', async () => {
    render(<PhoneAppFrame />);
    const sessions = await screen.findByTestId('phone-sessions');
    expect(within(sessions).getByRole('heading', { level: 1, name: 'Sessions' })).toBeTruthy();
    const needsYou = within(sessions).getByRole('region', { name: 'Needs you' });
    expect(within(needsYou).getAllByRole('listitem')).toHaveLength(2);
    expect(tabButton('Inbox, 2 waiting for you')).toBeTruthy();
    expect(tabButton('Sessions')).toHaveAttribute('aria-current', 'page');
    expect(window.location.search).toBe('?m=/sessions');
  });

  it('counts a central confirmation this phone may answer in the Inbox badge (Ruling P5-22)', async () => {
    usePhoneConfirmStore.setState({
      confirms: [{
        cardId: 'card-1', centralId: 'central-1', tool: 'session_kill', risk: 'destructive', summary: 'Kill the session',
        detail: null, targetSessionId: 's2', createdAt: Date.now(), expiresAt: Date.now() + 300_000,
      }],
    });
    render(<PhoneAppFrame />);
    expect(await screen.findByRole('button', { name: 'Inbox, 3 waiting for you' })).toBeTruthy();
  });

  it('counts a central’s alert the Inbox lists in the Inbox badge (Nov 26 2026)', async () => {
    useAttentionStore.setState({
      alerts: [{ id: 'al1', key: 'k', sessionId: 's2', centralId: '', centralSessionId: null, message: 'Stuck', raisedAt: 1, updatedAt: 1, count: 1 }],
    });
    render(<PhoneAppFrame />);
    expect(await screen.findByRole('button', { name: 'Inbox, 3 waiting for you' })).toBeTruthy();
  });

  it('counts an interrupted turn as waiting', async () => {
    const interruption = { kind: 'overloaded', line: 'API Error: 529', detectedAt: 1 } as unknown as Session['interruption'];
    useSessionStore.setState({ sessions: new Map([...fixtures(), ['s5', session('s5', 'Stopped', 'waiting', { interruption })]]) });
    render(<PhoneAppFrame />);
    expect(await screen.findByRole('button', { name: 'Inbox, 3 waiting for you' })).toBeTruthy();
  });

  it('pushes a session, hides the tab bar there, and comes back through history', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    const screenEl = await screen.findByTestId('phone-session');
    expect(within(screenEl).getByRole('heading', { level: 1 })).toHaveTextContent('Working one');
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    expect(window.location.search).toBe('?m=/sessions/s2/chat');
    expect(useSessionStore.getState().selectedSessionId).toBe('s2');

    await user.click(within(screenEl).getByRole('button', { name: 'Back to the list' }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions']));
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeTruthy();
    await waitFor(() => expect(useSessionStore.getState().selectedSessionId).toBeNull());
  });

  it('moves focus into a pushed screen, and back to the row that opened it on back (AASC-48)', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    const row = await screen.findByRole('button', { name: /Working one/ });
    await user.click(row);
    const screenEl = await screen.findByTestId('phone-session');
    await waitFor(() => expect(document.activeElement).toBe(screenEl));

    await user.click(within(screenEl).getByRole('button', { name: 'Back to the list' }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions']));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /Working one/ })));
  });

  it('Android’s back with the ⋯ sheet open closes the sheet, not the session (AASC-48)', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    const screenEl = await screen.findByTestId('phone-session');
    await user.click(within(screenEl).getByRole('button', { name: 'Session actions' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();

    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s2/chat']);
    expect(screen.getByTestId('phone-session')).toBeTruthy();

    // The next back pops the session as usual.
    act(() => window.history.back());
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions']));
  });

  it('answers the app’s back button: pops, then at the root warns and says leave (AASC-48)', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    await screen.findByTestId('phone-session');
    expect(typeof window.__aascNativeBack).toBe('function');

    let answer: string | undefined;
    act(() => { answer = window.__aascNativeBack?.(); });
    expect(answer).toBe('handled');
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions']));
    act(() => { answer = window.__aascNativeBack?.(); });
    expect(answer).toBe('handled');
    expect(await screen.findByText('Press back again to leave')).toBeTruthy();
    act(() => { answer = window.__aascNativeBack?.(); });
    expect(answer).toBe('leave');

    unmount();
    expect(window.__aascNativeBack).toBeUndefined();
  });

  it('keeps the tab bar hidden on the screens pushed from a session: Info and a diff', async () => {
    render(<PhoneAppFrame />);
    await screen.findByRole('navigation', { name: 'Main' });
    act(() => { usePhoneNavStore.getState().push('/sessions/s2/info'); });
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull());
    act(() => { usePhoneNavStore.getState().replace('/sessions/s2/changes/0'); });
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions.at(-1)).toBe('/sessions/s2/changes/0'));
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  });

  it('switches segments in place: Chat · Changes · Project (AASC-56)', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    const before = await screen.findByTestId('phone-session');
    expect(screen.queryByRole('tab', { name: 'Terminal' })).toBeNull();
    await user.click(await screen.findByRole('tab', { name: 'Project' }));
    // The same screen, not a new one: focus stays on the segment that was chosen.
    expect(screen.getByTestId('phone-session')).toBe(before);
    expect(screen.getByRole('tab', { name: 'Project' })).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: 'Project' })).toBeTruthy();
    expect(window.location.search).toBe('?m=/sessions/s2/project');
    expect(usePhoneNavStore.getState().stacks.sessions).toHaveLength(2);
  });

  it('opens the terminal full screen from ⋯, and Back returns to Chat (AASC-56)', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    await screen.findByTestId('phone-session');
    await user.click(screen.getByRole('button', { name: 'Session actions' }));
    await user.click(await screen.findByRole('button', { name: /^Terminal/ }));
    expect(await screen.findByTestId('terminal-container')).toHaveTextContent('term-s2');
    expect(window.location.search).toBe('?m=/sessions/s2/terminal');
    await user.click(screen.getByRole('button', { name: 'Back to Chat' }));
    await waitFor(() => expect(window.location.search).toBe('?m=/sessions/s2/chat'));
    expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s2/chat']);
  });

  it('keeps each tab its own stack', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await screen.findByTestId('phone-sessions');
    await user.click(tabButton('More'));
    await user.click(await screen.findByRole('button', { name: /Saved prompts/ }));
    expect(await screen.findByTestId('phone-more-saved-prompts')).toBeTruthy();
    await user.click(tabButton('Queue'));
    expect(await screen.findByTestId('phone-queue')).toBeTruthy();
    await user.click(tabButton('More'));
    expect(await screen.findByTestId('phone-more-saved-prompts')).toBeTruthy();
  });

  it('pops to the tab’s root when the current tab is tapped again', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await screen.findByTestId('phone-sessions');
    await user.click(tabButton('More'));
    await user.click(await screen.findByRole('button', { name: /Paired/ }));
    await user.click(await screen.findByRole('button', { name: /UI kit/ }));
    expect(await screen.findByTestId('phone-gallery')).toBeTruthy();
    await user.click(tabButton('More'));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.more).toEqual(['/more']));
  });

  it('opens an old ?session= link on the chat when the session waits for an answer', async () => {
    goTo('/?session=s1&tab=terminal');
    render(<PhoneAppFrame />);
    const screenEl = await screen.findByTestId('phone-session');
    expect(within(screenEl).getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(window.location.search).toBe('?m=/sessions/s1/chat');
  });

  it('opens an old link on the terminal when that was asked for', async () => {
    goTo('/?session=s4&tab=terminal');
    render(<PhoneAppFrame />);
    expect(await screen.findByTestId('terminal-container')).toHaveTextContent('term-s4');
    // A screen over the session's Chat (AASC-56): Back returns to Chat.
    expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s4/chat', '/sessions/s4/terminal']);
    expect(screen.getByRole('button', { name: 'Back to Chat' })).toBeTruthy();
  });

  it('does nothing with a link to a session this phone can’t see', async () => {
    goTo('/?session=hidden1&tab=conversation');
    render(<PhoneAppFrame />);
    expect(await screen.findByTestId('phone-sessions')).toBeTruthy();
    expect(window.location.search).toBe('?m=/sessions');
  });

  it('waits for the first snapshot before acting on a link', async () => {
    useWsStore.setState({ snapshotReceived: false });
    goTo('/?session=s3');
    render(<PhoneAppFrame />);
    expect(await screen.findByTestId('phone-sessions')).toBeTruthy();
    act(() => useWsStore.setState({ snapshotReceived: true }));
    expect(await screen.findByTestId('phone-session')).toBeTruthy();
  });

  it('opens a session another view selects (History "Open", search, a fork)', async () => {
    render(<PhoneAppFrame />);
    await screen.findByTestId('phone-sessions');
    act(() => useSessionStore.getState().selectSession('s4'));
    const screenEl = await screen.findByTestId('phone-session');
    expect(within(screenEl).getByRole('heading', { level: 1 })).toHaveTextContent('Idle one');
  });

  it('jumps to the next waiting session from "N more need you"', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Approve me/ }));
    await user.click(await screen.findByRole('button', { name: /1 more needs you/ }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s3/chat']));
    expect(within(screen.getByTestId('phone-session')).getByRole('heading', { level: 1 })).toHaveTextContent('Question');
  });

  it('lists the waiting sessions in the Inbox and opens them on its own stack', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await screen.findByTestId('phone-sessions');
    await user.click(tabButton(/Inbox/));
    const inbox = await screen.findByTestId('phone-inbox');
    expect(within(inbox).getByTestId('inbox-command')).toHaveTextContent('npm test');
    await user.click(within(inbox).getByRole('button', { name: /Question/ }));
    await screen.findByTestId('phone-session');
    expect(usePhoneNavStore.getState().tab).toBe('inbox');
    expect(usePhoneNavStore.getState().stacks.inbox).toEqual(['/inbox', '/sessions/s3/chat']);
  });

  it('scopes the phone tokens to <body> while mounted and drops ?m= when it goes', async () => {
    const { unmount } = render(<PhoneAppFrame />);
    await screen.findByTestId('phone-sessions');
    expect(document.body.classList.contains('phoneApp')).toBe(true);
    unmount();
    expect(document.body.classList.contains('phoneApp')).toBe(false);
    expect(window.location.search).toBe('');
  });

  it('hides the tab bar on a session\'s Info too, one level deeper than the session', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    const sessionEl = await screen.findByTestId('phone-session');
    await user.click(within(sessionEl).getByRole('button', { name: /^Working one/ }));
    expect(await screen.findByTestId('phone-info')).toBeTruthy();
    expect(window.location.search).toBe('?m=/sessions/s2/info');
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  });

  it('goes back from a Settings page to the Settings list, by back or a link', async () => {
    const user = userEvent.setup();
    goTo('/?m=/more/settings');
    const { unmount } = render(<PhoneAppFrame />);
    const list = await screen.findByTestId('phone-more-settings');
    await user.click(within(list).getByRole('button', { name: /^Appearance/ }));
    expect(await screen.findByTestId('phone-more-appearance')).toBeTruthy();
    expect(usePhoneNavStore.getState().stacks.more).toEqual(['/more', '/more/settings', '/more/settings/appearance']);
    // The Android back button walks the browser history.
    act(() => window.history.back());
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.more).toEqual(['/more', '/more/settings']));
    expect(await screen.findByTestId('phone-more-settings')).toBeTruthy();
    unmount();

    // A link straight to a Settings page stacks the Settings list under it.
    goTo('/?m=/more/settings/notifications');
    localStorage.removeItem(PHONE_NAV_KEY);
    render(<PhoneAppFrame />);
    expect(await screen.findByTestId('phone-more-notifications')).toBeTruthy();
    expect(usePhoneNavStore.getState().stacks.more).toEqual(['/more', '/more/settings', '/more/settings/notifications']);
    act(() => window.history.back());
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.more.at(-1)).toBe('/more/settings'));
  });

  it('wears this phone’s theme and text size on <body> while mounted, and clears them when the frame goes (AASC-58)', async () => {
    resetPhoneAppearanceForTest();
    useSettingsStore.setState({ themeName: 'monokai' });
    act(() => setPhoneTextScale(1.1));
    const { unmount } = render(<PhoneAppFrame />);
    await screen.findByTestId('phone-sessions');
    expect(document.body.getAttribute(PHONE_SCHEME_ATTR)).toBe('dark');
    expect(document.body.style.getPropertyValue('--ph-bg')).toBe(PHONE_PALETTES.monokai.bg);
    expect(document.body.style.getPropertyValue('--ph-text-scale')).toBe('0.88'); // 110 % of the 0.8 base
    act(() => useSettingsStore.setState({ themeName: 'light' }));
    expect(document.body.getAttribute(PHONE_SCHEME_ATTR)).toBe('light');
    expect(document.body.style.getPropertyValue('--ph-surface')).toBe(PHONE_PALETTES.light.surface);
    unmount();
    expect(document.body.hasAttribute(PHONE_SCHEME_ATTR)).toBe(false);
    expect(document.body.style.getPropertyValue('--ph-bg')).toBe('');
    expect(document.body.style.getPropertyValue('--ph-text-scale')).toBe('');
    act(() => setPhoneTextScale(1));
  });

  it('follows a re-keyed session under the top screen: Info and the session under it', async () => {
    goTo('/?m=/sessions/s2/info');
    render(<PhoneAppFrame />);
    expect(await screen.findByTestId('phone-info')).toBeTruthy();
    act(() => useComposerDraftStore.getState().setDraft('s2', 'half a thought'));
    const s2 = useSessionStore.getState().sessions.get('s2')!;
    act(() => useSessionStore.getState().updateSession({ ...s2, sessionId: 's2b', replacesId: 's2' }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s2b/chat', '/sessions/s2b/info']));
    expect(window.location.search).toBe('?m=/sessions/s2b/info');
    expect(await screen.findByTestId('phone-info')).toBeTruthy();
    expect(screen.queryByText('This session isn’t here')).toBeNull();
    expect(useComposerDraftStore.getState().drafts).toEqual({ s2b: 'half a thought' });
    act(() => useComposerDraftStore.getState().setDraft('s2b', ''));
  });

  // Dec 29 2026: a snapshot after a reconnect names no `replacesId`, only the terminal the session runs on.
  it('follows a session that got its real id while the app was away, with its draft', async () => {
    const start = useSessionStore.getState().sessions;
    const codex = session('term-9', 'New Codex', 'idle', { terminalId: 'term-9' });
    useSessionStore.setState({ sessions: new Map([...start, ['term-9', codex]]) });
    goTo('/?m=/sessions/term-9/chat');
    render(<PhoneAppFrame />);
    expect(await screen.findByTestId('phone-session')).toBeTruthy();
    act(() => useComposerDraftStore.getState().setDraft('term-9', 'half a thought'));
    act(() => useSessionStore.setState({ sessions: new Map([...start, ['codex-uuid', { ...codex, sessionId: 'codex-uuid' }]]) }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/codex-uuid/chat']));
    expect(useComposerDraftStore.getState().drafts).toEqual({ 'codex-uuid': 'half a thought' });
    act(() => useComposerDraftStore.getState().setDraft('codex-uuid', ''));
  });

  it('keeps the segment and the stack when the session on show re-keys', async () => {
    goTo('/?m=/sessions/s2/terminal');
    render(<PhoneAppFrame />);
    expect(await screen.findByTestId('phone-session-terminal')).toBeTruthy();
    await waitFor(() => expect(useSessionStore.getState().selectedSessionId).toBe('s2'));
    const s2 = useSessionStore.getState().sessions.get('s2')!;
    act(() => useSessionStore.getState().updateSession({ ...s2, sessionId: 's2b', replacesId: 's2' }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s2b/chat', '/sessions/s2b/terminal']));
    expect(useSessionStore.getState().selectedSessionId).toBe('s2b');
    expect(screen.getByTestId('terminal-container')).toBeTruthy();
    expect(window.location.search).toBe('?m=/sessions/s2b/terminal');
  });

  it('drops a selection left from the desktop layout (a window narrowed to a phone), so opening that session still works', async () => {
    useSessionStore.setState({ selectedSessionId: 's4' });
    render(<PhoneAppFrame />);
    await screen.findByTestId('phone-sessions');
    await waitFor(() => expect(useSessionStore.getState().selectedSessionId).toBeNull());
    act(() => useSessionStore.getState().selectSession('s4'));
    expect(await screen.findByTestId('phone-session')).toBeTruthy();
  });
});

describe('PhoneAppFrame split view (iPad, Nov 1 2026)', () => {
  let wide = true;
  const listeners = new Set<() => void>();
  beforeEach(() => {
    wide = true;
    listeners.clear();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return query === PHONE_SPLIT_MEDIA_QUERY && wide; },
      addEventListener: (_: string, fn: () => void) => { if (query === PHONE_SPLIT_MEDIA_QUERY) listeners.add(fn); },
      removeEventListener: (_: string, fn: () => void) => { listeners.delete(fn); },
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const rotate = (toWide: boolean) => act(() => { wide = toWide; for (const fn of [...listeners]) fn(); });

  it('shows the list, an empty right pane and the tab bar', async () => {
    render(<PhoneAppFrame />);
    const list = await screen.findByTestId('phone-list-pane');
    expect(within(list).getByTestId('phone-sessions')).toBeTruthy();
    expect(screen.getByText('Pick a session to open it here')).toBeTruthy();
    expect(screen.getByTestId('phone-app')).toHaveAttribute('data-split');
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(usePhoneNavStore.getState().split).toBe(true);
  });

  it('opens a row in the right pane, keeps the list and the tab bar, and marks the row', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    const sessionEl = await screen.findByTestId('phone-session');
    expect(within(sessionEl).getByRole('heading', { level: 1 })).toHaveTextContent('Working one');
    expect(screen.getByTestId('phone-list-pane')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(screen.getByTestId('session-row-s2')).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByText('Pick a session to open it here')).toBeNull();
  });

  it('swaps the right pane for another row instead of stacking it', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    await screen.findByTestId('phone-session');
    await user.click(screen.getByRole('button', { name: /Idle one/ }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s4/chat']));
    expect(screen.getByTestId('session-row-s4')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('session-row-s2')).not.toHaveAttribute('aria-current');
  });

  it('drills down inside the pane but opens over it from the list (Settings rows sit in both)', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(tabButton('More'));
    const list = await screen.findByTestId('phone-list-pane');
    act(() => usePhoneNavStore.getState().openFromRoot(['/more/settings']));
    const pane = (await screen.findByRole('heading', { level: 1, name: 'Settings' })).closest('[data-slot]') as HTMLElement;
    await user.click(within(pane).getByRole('button', { name: /^Appearance/ }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.more).toEqual(['/more', '/more/settings', '/more/settings/appearance']));
    await user.click(within(list).getByRole('button', { name: /^Translation/ }));
    await waitFor(() => expect(usePhoneNavStore.getState().stacks.more).toEqual(['/more', '/more/settings/translation']));
  });

  // Nov 2: the keyboard shrinks the iPad's WebView under the split's 600 px; collapsing
  // the split then blurred the composer and the keyboard flickered open and shut.
  it('keeps the split while the keyboard shrinks the window under a focused composer', async () => {
    const size = (w: number, h: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
    };
    size(1180, 820);
    try {
      const user = userEvent.setup();
      render(<PhoneAppFrame />);
      await user.click(await screen.findByRole('button', { name: /Working one/ }));
      const sessionEl = await screen.findByTestId('phone-session');
      act(() => { window.dispatchEvent(new Event('resize')); });
      const field = within(sessionEl).getAllByRole('textbox')[0];
      act(() => field.focus());
      act(() => { size(1180, 420); window.dispatchEvent(new Event('resize')); });
      rotate(false); // the media query now fails on height
      expect(screen.getByTestId('phone-app')).toHaveAttribute('data-split');
      expect(screen.getByTestId('phone-list-pane')).toBeTruthy();
      expect(document.activeElement).toBe(field);
    } finally {
      size(1024, 768);
    }
  });

  it('keeps the open session mounted across the split line, both ways', async () => {
    const user = userEvent.setup();
    render(<PhoneAppFrame />);
    await user.click(await screen.findByRole('button', { name: /Working one/ }));
    const sessionEl = await screen.findByTestId('phone-session');
    rotate(false);
    expect(screen.queryByTestId('phone-list-pane')).toBeNull();
    expect(screen.getByTestId('phone-session')).toBe(sessionEl);
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    rotate(true);
    expect(screen.getByTestId('phone-session')).toBe(sessionEl);
    expect(screen.getByTestId('phone-list-pane')).toBeTruthy();
  });
});
