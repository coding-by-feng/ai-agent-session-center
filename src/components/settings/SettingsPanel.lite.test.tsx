// SettingsPanel.lite.test.tsx — the Lite build keeps APPEARANCE, SOUND and TRANSLATION (lib/edition.ts).
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/lib/edition', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/edition')>()),
  IS_LITE: true,
}));
vi.mock('./ThemeSettings', () => ({ default: () => <div>Theme Settings</div> }));
vi.mock('@/components/ui/Modal', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { getClientId } from '@/lib/deviceIdentity';
import { usePresenceStore } from '@/stores/presenceStore';
import SettingsPanel from './SettingsPanel';

describe('SettingsPanel in the Lite build', () => {
  it('offers only APPEARANCE, SOUND and TRANSLATION, which holds the AI popup settings', () => {
    render(<SettingsPanel />);
    for (const kept of ['APPEARANCE', 'SOUND', 'TRANSLATION']) expect(screen.getByRole('tab', { name: kept })).toBeInTheDocument();
    for (const hidden of ['HOOKS', 'CENTRAL', 'SHORTCUTS', 'ADVANCED']) {
      expect(screen.queryByRole('tab', { name: hidden })).not.toBeInTheDocument();
    }
  });

  // Dec 28 2026: Lite has the User Center without an account: its devices, password and sharing.
  it('has DEVICES on this computer’s own window', () => {
    usePresenceStore.setState({ devices: [{ clientId: getClientId(), label: 'Fixture', address: '::1', isLocal: true, connections: 1, connectedAt: 0, lastSeenAt: 0 }] });
    render(<SettingsPanel />);
    expect(screen.getByRole('tab', { name: 'DEVICES' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'ACCOUNT' })).not.toBeInTheDocument();
    // Going on after a restart acts on its own, so Lite has its off switch too.
    expect(screen.getByRole('heading', { name: 'After a restart' })).toBeInTheDocument();
  });
});
