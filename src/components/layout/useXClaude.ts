/**
 * useXClaude — this computer's sign-in to XClaude and the servers it lists. Shared by the sign-in (under "Add a
 * device") and the servers (in the devices list), so a list that shows both asks once. Without the channel (a browser,
 * an older app) it asks nothing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteComputersAPI, XClaudeView } from '@/types/electron';

type Request = NonNullable<RemoteComputersAPI['xclaude']>;

export interface XClaude {
  view: XClaudeView;
  message: string;
  busy: boolean;
  run: (action: Parameters<Request>[0], order?: string) => Promise<void>;
}

export function useXClaude(request: Request | undefined): XClaude {
  const [view, setView] = useState<XClaudeView>({ state: 'out' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = useCallback<XClaude['run']>(async (action, order) => {
    if (!request || running.current) return;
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
  }, [request]);
  useEffect(() => {
    void run('status');
  }, [run]);
  // Signed out with something to say, it keeps looking too: XClaude's own faults read as refusals, and pass.
  const troubled = message !== '' || (view.state === 'out' && view.warning !== undefined);
  useEffect(() => {
    if (!request || (view.state === 'out' && !troubled)) return undefined;
    const timer = setInterval(() => void run('status'), view.state === 'pending' ? 5000 : 60000);
    return () => clearInterval(timer);
  }, [request, view.state, troubled, run]);
  return { view, message, busy, run };
}
