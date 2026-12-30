import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteComputersAPI, XClaudeView } from '@/types/electron';
import Button from '@/components/ui/Button';

export default function XClaudeDevices({
  request,
}: {
  request: NonNullable<RemoteComputersAPI['xclaude']>;
}) {
  const [view, setView] = useState<XClaudeView>({ state: 'out' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = useCallback(
    async (action: Parameters<typeof request>[0], order?: string) => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      try {
        const response = await request(action, order);
        if (!response.ok) {
          setMessage(response.error);
          return;
        }
        setMessage('');
        if (response.data.state !== 'opened') setView(response.data);
      } catch {
        setMessage('XClaude unavailable. Try again.');
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [request],
  );
  useEffect(() => {
    void run('status');
  }, [run]);
  // Signed out with something to say, it keeps looking too: XClaude's own faults read as refusals, and pass.
  const troubled = message !== '' || (view.state === 'out' && view.warning !== undefined);
  useEffect(() => {
    if (view.state === 'out' && !troubled) return;
    const timer = setInterval(() => void run('status'), view.state === 'pending' ? 5000 : 60000);
    return () => clearInterval(timer);
  }, [view.state, troubled, run]);
  return (
    <section
      aria-label="XClaude"
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: 8,
        overflowWrap: 'break-word',
        minWidth: 0,
      }}
    >
      {view.state === 'out' ? (
        <>
          <Button variant="primary" disabled={busy} onClick={() => void run('login')}>
            Sign in with XClaude
          </Button>
          {view.warning && <span role="status">{view.warning}</span>}
        </>
      ) : (
        <>
          {view.state === 'pending' && (
            <div role="status">
              Enter this code on xclaude.dev <strong>{view.code}</strong>
            </div>
          )}
          {view.state === 'ready' && (
            <>
              <strong>My XClaude VPS</strong>
              {view.workspaces.length === 0 && <span>No active dedicated VPS</span>}
              {view.workspaces.map((w) => (
                <Button key={w.id} disabled={busy} onClick={() => void run('connect', w.id)}>
                  Open VPS {w.id.slice(0, 8)}
                </Button>
              ))}
            </>
          )}
          <Button size="sm" disabled={busy} onClick={() => void run('logout')}>
            {view.state === 'pending' ? 'Cancel' : 'Sign out of XClaude'}
          </Button>
        </>
      )}
      {message && <span role="alert">{message}</span>}
    </section>
  );
}
