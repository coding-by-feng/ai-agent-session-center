/**
 * useDownload — save a project file, or a folder as a .zip, onto the phone (Nov 7 2026; folders Dec 24 2026).
 * How each place saves is phoneDownload.ts; in the iOS app it stays busy until the share sheet opens.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import { nativeAppPlatform } from '@/lib/platform';
import { SAVE_FILE_EVENT, downloadUrl, readSaveFileOutcome, startDownload } from '@/lib/phoneDownload';

/** Long enough for a few hundred MB over the LAN; past it the button frees itself (the app may still answer). */
const NATIVE_BUSY_MS = 10 * 60_000;

export function useDownload(projectPath: string): { saving: boolean; download: (path: string, name: string) => void } {
  const [pending, setPending] = useState<{ id: string; name: string } | null>(null);
  const counter = useRef(0);

  useEffect(() => {
    if (!pending) return;
    const onOutcome = (event: Event) => {
      const outcome = readSaveFileOutcome((event as CustomEvent).detail);
      if (!outcome || outcome.id !== pending.id) return;
      setPending(null);
      if (outcome.state === 'failed') showToast(outcome.message ?? `Couldn't save ${pending.name}.`, 'error');
    };
    const timer = window.setTimeout(() => setPending(null), NATIVE_BUSY_MS);
    window.addEventListener(SAVE_FILE_EVENT, onOutcome);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(SAVE_FILE_EVENT, onOutcome);
    };
  }, [pending]);

  const download = useCallback((path: string, name: string) => {
    counter.current += 1;
    const id = `${Date.now().toString(36)}-${counter.current}`;
    const started = startDownload(downloadUrl(projectPath, path), name, id);
    if (started === 'native') {
      setPending({ id, name });
      showToast(`Getting ${name}…`, 'info');
    } else if (started === 'unsupported') showToast('Update the AASC app to save files to this phone.', 'warning');
    else if (nativeAppPlatform() === 'android') showToast(`Saving ${name} to Downloads…`, 'info');
  }, [projectPath]);

  return { saving: pending !== null, download };
}
