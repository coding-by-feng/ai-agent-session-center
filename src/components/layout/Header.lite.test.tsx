// Header.lite.test.tsx — the app header in the Lite build: its own name, no memory chip, no workspace export/import.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { usePresenceStore } from '@/stores/presenceStore';
import type { DevicePresence } from '@/types';

vi.mock('@/lib/edition', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/edition')>()),
  IS_LITE: true,
  APP_DISPLAY_NAME: 'AI Agent Session Center Lite',
}));
vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'here' }));
vi.mock('./MemoryChip', () => ({ default: () => <div data-testid="memory-chip" /> }));
vi.mock('./DevicePresenceChip', () => ({ default: () => <div data-testid="devices-chip" /> }));

import Header from './Header';

describe('Header in the Lite build', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })));
  afterEach(() => vi.unstubAllGlobals());

  it('says which edition this is', () => {
    render(<Header />);
    expect(screen.getByText('AI AGENT SESSION CENTER LITE')).toBeInTheDocument();
  });

  it('hides the memory chip and workspace export/import, and offers no account even on this Mac', () => {
    // This Mac's own window: in Full the button would read "Settings and account" here.
    act(() => usePresenceStore.setState({ devices: [{ clientId: 'here', isLocal: true, label: 'Studio', connectedAt: 0 } as DevicePresence], controllers: new Map() }));
    render(<Header />);
    expect(screen.queryByTestId('memory-chip')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Settings and account' })).not.toBeInTheDocument();
    expect(screen.queryByTitle('Export workspace')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Import workspace')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    act(() => usePresenceStore.setState({ devices: [], controllers: new Map() }));
  });

  it('keeps the devices chip, which holds phone pairing and the password setting', () => {
    render(<Header />);
    expect(screen.getByTestId('devices-chip')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
  });
});
