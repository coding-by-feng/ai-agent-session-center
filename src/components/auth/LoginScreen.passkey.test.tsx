// Dec 18 2026: fingerprint / face sign-in on the login screen. The button shows only when the server has a
// passkey for this address AND this browser can use the device's unlock; a closed prompt says nothing, a
// refused passkey counts like a wrong password, and the password form always stays.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { LoginResult } from '@/hooks/useAuth';

const usable = vi.hoisted(() => ({ value: true }));
vi.mock('@/lib/passkeyClient', () => ({
  passkeysUsable: async () => usable.value,
  unlockName: () => 'Touch ID',
}));

import LoginScreen from './LoginScreen';

const noLogin = async (): Promise<LoginResult> => ({ success: false });

async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

describe('LoginScreen — fingerprint / face sign-in', () => {
  beforeEach(() => { usable.value = true; });

  it('offers "Sign in with Touch ID" above the password when both sides can', async () => {
    render(<LoginScreen onLogin={noLogin} passkeys onPasskey={vi.fn()} />);
    await settle();
    expect(screen.getByRole('button', { name: /Sign in with Touch ID/ })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Password')).toBeInTheDocument();
    expect(screen.getByText('Sign in to continue')).toBeInTheDocument();
  });

  it('hides it when the server has no passkey here, or the browser can’t (plain http, an IP address)', async () => {
    const { unmount } = render(<LoginScreen onLogin={noLogin} onPasskey={vi.fn()} />);
    await settle();
    expect(screen.queryByRole('button', { name: /Touch ID/ })).toBeNull();
    expect(screen.getByText('Enter password to continue')).toBeInTheDocument();
    unmount();
    usable.value = false;
    render(<LoginScreen onLogin={noLogin} passkeys onPasskey={vi.fn()} />);
    await settle();
    expect(screen.queryByRole('button', { name: /Touch ID/ })).toBeNull();
  });

  it('a closed prompt shows no error', async () => {
    const onPasskey = vi.fn(async (): Promise<LoginResult> => ({ success: false, cancelled: true }));
    render(<LoginScreen onLogin={noLogin} passkeys onPasskey={onPasskey} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Touch ID/ }));
    await settle();
    expect(onPasskey).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a refused passkey says how many tries are left, and a block locks both ways in', async () => {
    const onPasskey = vi.fn(async (): Promise<LoginResult> => ({ success: false, error: 'x', attemptsLeft: 3 }));
    render(<LoginScreen onLogin={noLogin} passkeys onPasskey={onPasskey} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /Touch ID/ }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Not accepted · 3 tries left');
    onPasskey.mockResolvedValueOnce({ success: false, retryAfter: 900 });
    fireEvent.click(screen.getByRole('button', { name: /Touch ID/ }));
    await settle();
    expect(screen.getByText('Too many wrong passwords.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Touch ID/ })).toBeDisabled();
    expect(screen.getByPlaceholderText('Password')).toBeDisabled();
  });
});
