/**
 * useKeepAwake — this computer's "keep awake" choice, saved by its server (`GET` / `POST /api/config/keep-awake`).
 * Shared by Full's POWER & MEMORY section and Lite's KeepAwakeControl. `mode` stays null on any other device.
 */
import { useCallback, useEffect, useState } from 'react';

export type KeepAwakeMode = 'off' | 'busy' | 'always';

export const isKeepAwakeMode = (v: unknown): v is KeepAwakeMode => v === 'off' || v === 'busy' || v === 'always';

export function useKeepAwake() {
  /** Null until this computer's server answers; stays null on a remote device. */
  const [mode, setMode] = useState<KeepAwakeMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/config/keep-awake', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json()) as { data?: { mode?: unknown } };
        if (!controller.signal.aborted && isKeepAwakeMode(body.data?.mode)) setMode(body.data.mode);
      })
      .catch(() => { /* an older or unreachable server: show nothing */ });
    return () => controller.abort();
  }, []);

  const choose = useCallback(async (next: KeepAwakeMode) => {
    const previous = mode;
    setMode(next);
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/config/keep-awake', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setMode(previous);
      setError('Couldn’t save. Try again.');
    } finally {
      setSaving(false);
    }
  }, [mode]);

  return { mode, saving, error, choose };
}
