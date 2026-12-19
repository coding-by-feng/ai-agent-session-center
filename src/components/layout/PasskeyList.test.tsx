// Dec 18 2026: the devices panel lists fingerprint / face sign-ins and removes one.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@/lib/passkeyClient', () => ({ listPasskeys: api.list, removePasskey: api.remove }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import PasskeyList from './PasskeyList';

const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('PasskeyList', () => {
  beforeEach(() => { api.list.mockReset(); api.remove.mockReset(); });

  it('lists each passkey with its address, and removes one', async () => {
    api.list.mockResolvedValue([
      { id: 'a', label: 'iPad · Face ID or Touch ID', rpId: 'mac.tail1234.ts.net', createdAt: Date.UTC(2026, 11, 18), lastUsedAt: null },
      { id: 'b', label: 'Mac · Touch ID', rpId: 'mac.tail1234.ts.net', createdAt: Date.UTC(2026, 11, 18), lastUsedAt: null },
    ]);
    api.remove.mockResolvedValue(true);
    render(<PasskeyList />);
    await settle();
    expect(screen.getByText('iPad · Face ID or Touch ID')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Mac · Touch ID' }));
    await settle();
    expect(api.remove).toHaveBeenCalledWith('b');
    expect(screen.queryByText('Mac · Touch ID')).toBeNull();
  });

  it('says how to add one when there are none, and shows nothing when the server can’t say', async () => {
    api.list.mockResolvedValue([]);
    const { unmount } = render(<PasskeyList />);
    await settle();
    expect(screen.getByText(/None yet/)).toBeInTheDocument();
    unmount();
    api.list.mockResolvedValue(null);
    const { container } = render(<PasskeyList />);
    await settle();
    expect(container).toBeEmptyDOMElement();
  });
});
