// Dec 3 2026: the header's project line (ProjectPathLine) — shown when the title isn't the folder name, reset per session.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import SessionSwitcher from './SessionSwitcher';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';

vi.mock('./DiskChip', () => ({ default: () => null }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => [] }));

const session = (id: string, title: string, projectName: string, projectPath: string) => ({
  sessionId: id, title, projectName, projectPath,
  status: 'idle', cliSource: 'claude', startedAt: Date.now(), lastActivityAt: Date.now(),
}) as Session;

const EXMOUTH = session('s1', 'Exmouth Development', 'exmouth', '/Users/someone/Documents/claude/exmouth');
const OTHER = session('s2', 'Other work', 'other', '/Users/someone/other');
const SAME_NAME = session('s3', 'agent-manager', 'agent-manager', '/Users/someone/agent-manager');
const all = new Map([EXMOUTH, OTHER, SAME_NAME].map((s) => [s.sessionId, s]));

const strip = (current: Session) => (
  <SessionSwitcher currentSession={current} sessions={all} onSwitch={vi.fn()} onClose={vi.fn()} />
);
const projectButton = () => screen.getByRole('button', { name: /^Project folder/ });

beforeEach(() => {
  useCentralFeatureStore.setState({ on: true });
  useSessionStore.setState({ sessions: all } as never);
  useRoomStore.setState({ rooms: [] });
  useUiStore.setState({
    activeModal: null, sessionSortMode: 'room', navPosition: 'top', maximized: false,
    navRailCollapsed: false, selectedRoomIds: new Set(), cardDisplayMode: 'detailed',
  } as never);
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the project line under the session title', () => {
  it('shows the folder name, and the full path on a click', () => {
    render(strip(EXMOUTH));
    expect(projectButton()).toHaveTextContent(/^exmouth$/);
    fireEvent.click(projectButton());
    expect(projectButton()).toHaveTextContent('/Users/someone/Documents/claude/exmouth');
  });

  it('switching session shows the next one\'s folder name, not a path left open', () => {
    const { rerender } = render(strip(EXMOUTH));
    fireEvent.click(projectButton());
    rerender(strip(OTHER));
    expect(projectButton()).toHaveTextContent(/^other$/);
    expect(projectButton()).toHaveAttribute('aria-expanded', 'false');
    rerender(strip(EXMOUTH));
    expect(projectButton()).toHaveTextContent(/^exmouth$/);
  });

  it('is absent when the title is the folder name, as before', () => {
    render(strip(SAME_NAME));
    expect(screen.queryByRole('button', { name: /^Project folder/ })).toBeNull();
  });
});
