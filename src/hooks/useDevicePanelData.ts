/**
 * useDevicePanelData — the two things the devices chip reads from this computer's own server. They were inside
 * DevicePresenceChip until the panel learned its keyboard (Nov 20 2026) and behave as they did there.
 */
import { useEffect, useRef, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import { accountPhoneNotice, newAccountPhones } from '@/lib/accountPhoneNotice';
import { listPairedPhones, type PairedPhone } from '@/lib/mobilePairingApi';

/** How often the Mac re-reads its paired phones for the chip's phone and tablet counts. */
const PHONES_POLL_MS = 30_000;

/**
 * The paired phones behind the chip's 📱 count (Oct 22 2026): live sockets alone missed every paired phone with its
 * app closed. Mac only (the list is a local route). Re-read when presence changes, since a phone opening its app is
 * a presence change, and on a slow poll for renames and revokes. Null until read, and while `enabled` is false.
 *
 * It also says when a phone joined through the AASC Cloud account (plan 17): an account phone connects with no
 * Allow click, so the owner is told here.
 */
export function usePairedPhones(enabled: boolean, deviceKey: string): PairedPhone[] | null {
  const [pairedPhones, setPairedPhones] = useState<PairedPhone[] | null>(null);
  // The last list read, for the toast. Kept across the effect's restarts.
  const lastPhonesRef = useRef<PairedPhone[] | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    const load = () => {
      listPairedPhones(controller.signal)
        .then((list) => {
          if (controller.signal.aborted) return;
          for (const p of newAccountPhones(lastPhonesRef.current, list)) showToast(accountPhoneNotice(p), 'info', 8000);
          lastPhonesRef.current = list;
          setPairedPhones(list);
        })
        .catch(() => { /* a background count: keep the last one */ });
    };
    load();
    const timer = setInterval(load, PHONES_POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [enabled, deviceKey]);
  return pairedPhones;
}
