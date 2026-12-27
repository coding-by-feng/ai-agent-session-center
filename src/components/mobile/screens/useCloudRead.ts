/**
 * useCloudRead — one read of the phone's AASC Cloud view (AASC-51): loads on
 * mount, refreshes on demand (pull to refresh, the Refresh button), and keeps
 * the last answer on screen when a refresh fails, so a failure never blanks
 * what the phone already shows. `read` must be stable (useCallback).
 * `kept` (Dec 27 2026): the last answer kept on the phone, shown until the first one arrives; a refusal clears it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CloudFetchError } from '@/lib/chat/cloudBrowseApi';

export interface CloudRead<T> {
  data: T | null;
  /** The last read's failure, cleared by the next good one. */
  error: CloudFetchError | null;
  /** A first answer (or failure) has arrived. */
  loaded: boolean;
  refresh: () => Promise<void>;
}

type Reader<T> = (options: { refresh: boolean; signal: AbortSignal }) => Promise<T>;

const asFetchError = (err: unknown): CloudFetchError =>
  err instanceof CloudFetchError ? err : new CloudFetchError('unreachable');

/** After a failure: what was on screen stays, unless the Mac refused it. */
const failedWith = <T,>(was: Omit<CloudRead<T>, 'refresh'>, error: CloudFetchError, keeps: boolean) =>
  ({ data: keeps && error.refused ? null : was.data, error, loaded: true });

export function useCloudRead<T>(read: Reader<T>, kept?: () => T | null): CloudRead<T> {
  const [state, setState] = useState<Omit<CloudRead<T>, 'refresh'>>(() => {
    const data = kept?.() ?? null;
    return { data, error: null, loaded: data !== null };
  });
  const keeps = kept !== undefined;
  /** Aborted when the screen goes away, so a late answer never lands. */
  const alive = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    alive.current = controller;
    read({ refresh: false, signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setState({ data, error: null, loaded: true }); })
      .catch((err: unknown) => { if (!controller.signal.aborted) setState((s) => failedWith(s, asFetchError(err), keeps)); });
    return () => controller.abort();
  }, [read, keeps]);

  const refresh = useCallback(async () => {
    const signal = alive.current?.signal;
    if (!signal || signal.aborted) return;
    try {
      const data = await read({ refresh: true, signal });
      if (!signal.aborted) setState({ data, error: null, loaded: true });
    } catch (err) {
      if (!signal.aborted) setState((s) => failedWith(s, asFetchError(err), keeps));
    }
  }, [read, keeps]);

  return { ...state, refresh };
}
