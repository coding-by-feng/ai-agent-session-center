/** Whether new sessions are shared, and whether phones may read secret files: this computer's own two settings. */
import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import { useT } from '@/stores/languageStore';

async function readFlag(url: string, key: string, signal: AbortSignal): Promise<boolean | null> {
  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  return ((await res.json()) as Record<string, unknown>)[key] === true;
}

export interface Flag {
  /** Null: not read. */
  on: boolean | null;
  busy: boolean;
  set: (on: boolean) => void;
}

export function useFlag(url: string, key: string): Flag {
  const t = useT();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    readFlag(url, key, controller.signal).then(
      (value) => { if (!controller.signal.aborted) setOn(value); },
      () => {},
    );
    return () => controller.abort();
  }, [url, key]);
  const set = useCallback((next: boolean) => {
    setBusy(true);
    void (async () => {
      try {
        const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [key]: next }) });
        if (!res.ok) throw new Error(String(res.status));
        setOn(next);
      } catch {
        showToast(t('uc.settingFailed'), 'error');
      } finally {
        setBusy(false);
      }
    })();
  }, [url, key, t]);
  return { on, busy, set };
}
