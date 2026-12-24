/**
 * FullControlCard — in place of something that needs Full control (Dec 24 2026): what to do next, one state at a
 * time. Off: how to turn it on at the Mac. Locked: Unlock. Over a plain connection or in an older app: what is missing.
 */
import { useEffect, type ReactNode } from 'react';
import { Button, EmptyState } from './kit';
import { useFullControlStore, type FullControlView } from '@/stores/fullControlStore';

const TEXT: Record<Exclude<FullControlView, 'open' | 'free' | 'unknown'>, { title: string; message: string }> = {
  off: {
    title: 'Needs Full control',
    message: 'On your Mac, click the devices button at the top right, then tick Full control under this phone.',
  },
  locked: { title: 'Locked', message: 'Unlock with Face ID, your fingerprint or your passcode. It stays open for 10 minutes.' },
  plain: {
    title: 'Needs an encrypted connection',
    message: 'This phone reaches the Mac without encryption. Pair it again from the Mac, or connect through Tailscale.',
  },
  'old-app': { title: 'Update the app', message: 'This version of the AASC app can’t unlock Full control yet.' },
};

export default function FullControlCard() {
  const view = useFullControlStore((s) => s.view);
  const busy = useFullControlStore((s) => s.busy);
  const error = useFullControlStore((s) => s.error);
  const refresh = useFullControlStore((s) => s.refresh);
  const unlock = useFullControlStore((s) => s.unlock);
  if (view === 'open' || view === 'free') return null;
  if (view === 'unknown') {
    return error
      ? <EmptyState title="Couldn’t ask the Mac" message={error} action={<Button onClick={() => void refresh()}>Try again</Button>} />
      : <EmptyState live title="Loading…" />;
  }
  const action = view === 'locked'
    ? <Button variant="primary" loading={busy} loadingLabel="Unlocking…" onClick={() => void unlock()}>Unlock</Button>
    : view === 'off' || view === 'plain' ? <Button onClick={() => void refresh()}>Check again</Button> : undefined;
  return (
    <EmptyState
      title={TEXT[view].title}
      message={error ? <span role="alert">{error}</span> : TEXT[view].message}
      action={action}
    />
  );
}

/** `children` only while Full control is open; otherwise the card. Nothing of theirs is mounted before that. */
export function FullControlGate({ children }: { children: ReactNode }) {
  const view = useFullControlStore((s) => s.view);
  const refresh = useFullControlStore((s) => s.refresh);
  useEffect(() => { void refresh(); }, [refresh]);
  // Back from the Mac or the lock screen: ask again what it is now.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);
  return view === 'open' || view === 'free' ? <>{children}</> : <FullControlCard />;
}
