// SessionsScreen.devices.test.tsx — the devices switcher at the top of Sessions (Dec 9 2026): with the phone app's
// list of computers the row replaces the bar's computer button; a chip asks the app to open its computer; managing
// computers moves to ⋯. Without a list (a phone browser, an older app) the button stays. Every fetch is a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('./CliLoginBanner', () => ({ default: () => null }));
vi.mock('@/lib/sessionRefresh', () => ({ refreshSessionList: vi.fn(async () => true) }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => [], useRankedProjects: () => [] }));

vi.mock('@/hooks/useCalledSessions', () => ({ useCalledSessions: () => new Set() }));
import SessionsScreen from './SessionsScreen';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';

const IOS = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 AASC-Mobile/1 (ios)';
const A = '6f1c2a10-0000-4000-8000-000000000001';
const B = '6f1c2a10-0000-4000-8000-000000000002';
const list = [{ id: B, name: 'MacBook-Air' }, { id: A, name: 'Macmini', current: true }];

let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  useCentralFeatureStore.setState({ on: true });
  useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
  useWsStore.setState({ snapshotReceived: true, connected: true, hiddenCount: 0 });
  usePhoneNavStore.setState({ tab: 'sessions', stacks: defaultStacks() });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IOS);
  assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign, hash: window.location.hash, pathname: '/', search: '', hostname: 'localhost' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

const withList = () => sessionStorage.setItem('aasc.shellComputers', JSON.stringify(list.map((c) => ({ current: false, ...c }))));

describe('Sessions: the devices switcher', () => {
  it('shows the computers at the top, the one in use first, instead of the bar’s computer button', () => {
    withList();
    render(<SessionsScreen />);
    const row = screen.getByRole('group', { name: 'Computers' });
    const items = within(row).getAllByText(/Mac/);
    expect(items.map((e) => e.textContent)).toEqual(['Macmini', 'MacBook-Air']);
    expect(within(row).getByLabelText('Macmini, in use, online').getAttribute('aria-current')).toBe('true');
    expect(screen.queryByTestId('computer-button')).toBeNull();
  });

  it('a chip asks the phone app to open its computer', () => {
    withList();
    render(<SessionsScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to MacBook-Air' }));
    expect(assign).toHaveBeenCalledWith(`capacitor://localhost/?tap=1&open=${B}`);
    expect(screen.getByText('Opening MacBook-Air…')).toBeTruthy();
  });

  it('managing computers is in ⋯', () => {
    withList();
    render(<SessionsScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage computers/ }));
    expect(assign).toHaveBeenCalledWith('capacitor://localhost/?tap=1&switch=1');
  });

  it('without the app’s list (an older app, a phone browser) the computer button stays and no row shows', () => {
    render(<SessionsScreen />);
    expect(screen.queryByRole('group', { name: 'Computers' })).toBeNull();
    expect(screen.getByTestId('computer-button')).toBeTruthy();
  });
});
