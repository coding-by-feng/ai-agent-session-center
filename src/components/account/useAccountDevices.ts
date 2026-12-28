/**
 * useAccountDevices — every device on this computer's AASC Cloud account, for the User Center's one list.
 *
 * Read when the page opens, when the connection changes and after a device is removed; never on a timer. One read at
 * a time: a new one cancels the one that is out, so a list read before a removal can't bring the device back. A read
 * that fails keeps the devices it couldn't replace and says they may be out of date.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { bindingKey } from '@/components/resources/cloud/cloudSession';
import { CloudApiError, cloudApi, type AccountDevice, type CloudReviewBinding } from '@/lib/cloudApi';

export interface AccountDevicesState {
  /** Null: not read, or not signed in. */
  devices: AccountDevice[] | null;
  /** `needs-sign-in`: this computer signed in before devices could be listed. */
  problem: 'needs-sign-in' | 'failed' | null;
  refresh: () => void;
}

/** `binding`: the connection it is read under; null while there is no working account. */
export function useAccountDevices(binding: CloudReviewBinding | null): AccountDevicesState {
  const key = binding === null ? '' : bindingKey(binding);
  const [read, setRead] = useState<{ key: string; devices: AccountDevice[] | null; problem: AccountDevicesState['problem'] }>(
    { key: '', devices: null, problem: null },
  );
  const out = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    out.current?.abort();
    if (key === '') return;
    const controller = new AbortController();
    out.current = controller;
    cloudApi.accountDevices(controller.signal).then(
      ({ devices }) => { if (!controller.signal.aborted) setRead({ key, devices, problem: null }); },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        const code = err instanceof CloudApiError ? err.code : null;
        setRead((old) => ({
          key,
          devices: old.key === key ? old.devices : null,
          problem: code === 'not_connected' ? null : code === 'needs_sign_in' ? 'needs-sign-in' : 'failed',
        }));
      },
    );
  }, [key]);

  useEffect(() => {
    refresh();
    return () => out.current?.abort();
  }, [refresh]);

  // Another account's list never shows, not even until its own first read lands.
  const mine = read.key === key && key !== '';
  return { devices: mine ? read.devices : null, problem: mine ? read.problem : null, refresh };
}
