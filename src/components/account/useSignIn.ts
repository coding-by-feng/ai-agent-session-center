/**
 * useSignIn — signing in to AASC Cloud with Google (AASC-61): the browser does the signing in, and the User Center
 * waits for this computer's connection to change, or for the error the attempt left on it.
 */
import { plainError } from '@/lib/requestJson';
import { useEffect, useRef, useState } from 'react';
import type { CloudSession } from '@/components/resources/cloud/cloudSession';
import { cloudApi } from '@/lib/cloudApi';
import { useT } from '@/stores/languageStore';
import { refreshNotesConnection } from '@/stores/skillNotesStore';
import type { CloudStatus } from '@/types/cloud';

const POLL_MS = 2_000;
/** = the server's SIGN_IN_PENDING_MS: after this it has dropped the attempt anyway. */
const WAIT_MS = 600_000;

export interface SignIn {
  /** This computer has no working connection, so signing in is what to offer. */
  offered: boolean;
  waiting: boolean;
  error: string | null;
  start: () => void;
  cancel: () => void;
  /** A connection made or ended elsewhere on the page (a code, a sign-out): shown at once. */
  adopt: (next: CloudStatus) => void;
}

export function useSignIn(session: CloudSession): SignIn {
  const t = useT();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorAtStart = useRef<string | null>(null);

  const adopt = (next: CloudStatus) => {
    session.apply(next);
    void refreshNotesConnection().catch(() => {});
  };

  useEffect(() => {
    if (!waiting) return undefined;
    const cut = new AbortController();
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started >= WAIT_MS) {
        setWaiting(false);
        setError(t('uc.signIn.timeout'));
        return;
      }
      cloudApi.status(cut.signal).then((next) => {
        if (cut.signal.aborted) return;
        if (next.connection && next.state !== 'revoked') {
          setWaiting(false);
          adopt(next);
        } else if (next.lastError && next.lastError !== errorAtStart.current) {
          setWaiting(false);
          setError(next.lastError);
        }
      }).catch(() => {});
    }, POLL_MS);
    return () => {
      clearInterval(timer);
      cut.abort();
    };
    // `adopt` only forwards the status; the poll restarts on `waiting` alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  const start = () => {
    setError(null);
    errorAtStart.current = session.status.lastError;
    void (async () => {
      try {
        // The name this computer has in the account until it is changed in the connection details.
        const { deviceName } = await cloudApi.defaults(new AbortController().signal);
        const { url } = await cloudApi.googleStart({ deviceName }, new AbortController().signal);
        // In the desktop app attachWindowOpenPolicy hands this to the system browser.
        window.open(url, '_blank', 'noopener');
        setWaiting(true);
      } catch (err) {
        setError(plainError(err instanceof Error ? err.message : t('uc.signIn.failed')));
      }
    })();
  };
  const cancel = () => {
    setWaiting(false);
    void cloudApi.googleCancel().catch(() => {});
  };

  return {
    offered: session.loaded && session.error === null
      && (session.status.connection === null || session.status.state === 'revoked'),
    waiting, error, start, cancel, adopt,
  };
}
