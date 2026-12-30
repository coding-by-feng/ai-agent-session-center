/**
 * CloudSessionProvider — this Mac's AASC cloud connection for the whole RESOURCES tab (Oct 23
 * 2026; until then it lived inside the lazy Cloud section). Projects, the cloud account button and
 * its dialog all need it (Nov 13 2026: Cloud sync, and with it the Library's cloud state, was
 * removed); the heavy views stay lazy.
 *
 * Status is read from the local server (`/api/resources/cloud/status`) at mount and every 15 s;
 * the device token never reaches the browser. An identity change (connect, disconnect, another
 * window) advances `epoch`, which cancels every pending action so nothing completes against a
 * different account.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CloudStatus } from '@/types/cloud';
import { cloudApi } from '@/lib/cloudApi';
import { useSkillNotesStore } from '@/stores/skillNotesStore';
import { CloudContext, bindingKey, cloudError, type CloudSession } from './cloudSession';

const STATUS_POLL_MS = 15_000;

/**
 * `borrow` (Dec 23 2026, Settings › Account): a session another provider already runs (the page's,
 * lent through pageCloudSession). While set, this one reads and polls nothing and passes that one on,
 * so a consumer keeps one element whichever session it uses.
 */
export default function CloudSessionProvider({ children, borrow = null }: { children: ReactNode; borrow?: CloudSession | null }) {
  const borrowing = borrow !== null;
  const [status, setStatus] = useState<CloudStatus>({
      connection: null,
      state: 'disconnected',
      lastError: null,
    }),
    [epoch, setEpoch] = useState(0),
    [changed, setChanged] = useState(false),
    [error, setError] = useState<string | null>(null),
    [loaded, setLoaded] = useState(false),
    [checking, setChecking] = useState(false);
  const current = useRef(0),
    observed = useRef<CloudStatus>(status),
    request = useRef<AbortController | null>(null);
  const apply = useCallback((next: CloudStatus) => {
    request.current?.abort();
    if (bindingKey(next.connection) !== bindingKey(observed.current.connection)) {
      current.current++;
      setEpoch(current.current);
    }
    observed.current = next;
    setStatus(next);
    setChanged(false);
    setLoaded(true);
    setError(null);
    setChecking(false);
  }, []);
  const refresh = useCallback(
    (recheck = false) => {
      request.current?.abort();
      const c = new AbortController();
      request.current = c;
      setChecking(recheck);
      const binding = observed.current.connection;
      // A recheck that fails is an answer, not a broken connection: this computer's own server then knows
      // whether the cloud is away or signed it out. Only when that can't be read either is it an error.
      const read = recheck && binding
        ? cloudApi.recheck(binding, c.signal).catch((e: unknown) => {
            if (c.signal.aborted) throw e;
            return cloudApi.status(c.signal);
          })
        : cloudApi.status(c.signal);
      void read
        .then((next) => {
          if (!c.signal.aborted) apply(next);
        })
        .catch((e) => {
          if (!c.signal.aborted) {
            setError(cloudError(e));
            setLoaded(true);
            setChecking(false);
            setStatus((old) => ({ ...old, state: old.connection ? 'offline' : 'disconnected' }));
          }
        });
    },
    [apply],
  );
  useEffect(() => {
    if (borrowing) return undefined;
    refresh();
    const timer = setInterval(() => refresh(), STATUS_POLL_MS);
    const unsub = useSkillNotesStore.subscribe((next, prev) => {
      if (bindingKey(next.connection) !== bindingKey(prev.connection)) {
        current.current++;
        setEpoch(current.current);
        setChanged(bindingKey(next.connection) !== bindingKey(observed.current.connection));
        // Re-read status; never retry the interrupted resource, project or notes action.
        refresh();
      }
    });
    return () => {
      request.current?.abort();
      // The numeric epoch intentionally advances when this mount ends.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      current.current++;
      clearInterval(timer);
      unsub();
    };
  }, [refresh, borrowing]);
  const value = useMemo<CloudSession>(
    () => ({
      status,
      epoch,
      current: () => current.current,
      refresh,
      changed,
      apply,
      loaded,
      checking,
      error,
    }),
    [status, epoch, refresh, changed, apply, loaded, checking, error],
  );
  return <CloudContext.Provider value={borrow ?? value}>{children}</CloudContext.Provider>;
}
