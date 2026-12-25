import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import RemoteComputerFrames from './RemoteComputerFrames';
import { useUiStore } from '@/stores/uiStore';
import type { RemoteFrame } from '@/lib/remoteStrip';

const NOW = 10_000_000;
const ONLINE: RemoteFrame = {
  id: 'studio', name: 'Studio', online: true, message: null, sharedSessions: 2, needsYou: 1,
  sessions: [
    { id: 's1', title: 'API refactor', status: 'working', agent: 'claude', lastActivityAt: NOW - 4 * 60_000 },
    { id: 's2', title: 'Deploy', status: 'approval', agent: 'codex', lastActivityAt: null },
  ],
};
const OFFLINE: RemoteFrame = { id: 'air', name: 'Air', online: false, message: 'Nothing answered', sharedSessions: null, needsYou: null, sessions: [] };

const open = vi.fn(async () => ({ ok: true as const, data: null }));

beforeEach(() => {
  useUiStore.setState({ frameGroupFolds: new Set() });
  open.mockClear();
  (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { open } };
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('RemoteComputerFrames', () => {
  it('draws nothing without frames: no divider either', () => {
    const { container } = render(<RemoteComputerFrames frames={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('draws a divider, then a frame per computer with its counts and cards', () => {
    render(<RemoteComputerFrames frames={[ONLINE, OFFLINE]} now={NOW} />);
    expect(screen.getByRole('separator', { name: 'Other computers' })).toBeInTheDocument();
    const studio = screen.getByTestId('remote-frame-studio');
    expect(studio).toHaveTextContent('Studio');
    expect(studio).toHaveTextContent('2 · 1 needs you');
    expect(screen.getByTestId('remote-card-s1')).toHaveTextContent('API refactor');
  });

  it('leaves the divider out when nothing of this computer comes before', () => {
    render(<RemoteComputerFrames frames={[ONLINE]} divider={false} now={NOW} />);
    expect(screen.queryByRole('separator')).toBeNull();
  });

  it('greys an offline computer to its header: no cards, no open, no fold toggle', () => {
    render(<RemoteComputerFrames frames={[OFFLINE]} now={NOW} />);
    const air = screen.getByTestId('remote-frame-air');
    expect(air).toHaveTextContent('Offline');
    expect(air).toHaveAttribute('title', 'Air: Nothing answered');
    expect(air.querySelectorAll('button')).toHaveLength(0);
  });

  it('opens the computer at the session a card names', () => {
    render(<RemoteComputerFrames frames={[ONLINE]} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: /^API refactor, Working, on Studio/ }));
    expect(open).toHaveBeenCalledWith('studio', 's1');
  });

  it('opens the dashboard from the header', () => {
    render(<RemoteComputerFrames frames={[ONLINE]} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Studio' }));
    expect(open).toHaveBeenCalledWith('studio', undefined);
  });

  it('folds a frame to its header', () => {
    render(<RemoteComputerFrames frames={[ONLINE]} now={NOW} />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Studio' }));
    expect(screen.queryByTestId('remote-card-s1')).toBeNull();
    expect(screen.getByRole('button', { name: 'Expand Studio' })).toHaveAttribute('aria-expanded', 'false');
  });
});
