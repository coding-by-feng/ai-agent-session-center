/**
 * usePairings — the phones and computers paired with this one, as its own server lists them, read every 2 seconds
 * while something shows them (Dec 28 2026; it was PhonePairing's own poll). This computer's page only: the route
 * answers nothing else.
 */
import { plainError } from '@/lib/requestJson';
import { useCallback, useEffect, useState } from 'react';
import { loadPhonePairing, type AccountEnrollState, type PairedPhone, type PhonePairingState } from '@/lib/mobilePairingApi';

/** Fast enough that a device waiting for Allow shows while the person still holds it. */
const POLL_MS = 2000;

export interface Pairings {
  /** Null until the first answer. */
  state: PhonePairingState | null;
  devices: readonly PairedPhone[];
  replaced: readonly string[];
  error: string | null;
  /** The clock the rows read "3 min ago" by; moves with each poll. */
  now: number;
  refresh: () => Promise<void>;
  setAccountEnroll: (next: AccountEnrollState) => void;
}

const NONE: readonly PairedPhone[] = [];
const NO_IDS: readonly string[] = [];

const words = (err: unknown) => plainError(err instanceof Error ? err.message : String(err));

export function usePairings(): Pairings {
  const [state, setState] = useState<PhonePairingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const took = useCallback((next: PhonePairingState) => {
    setState(next);
    setError(null);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const read = () => {
      loadPhonePairing(controller.signal).then(
        (next) => { if (!controller.signal.aborted) took(next); },
        (err: unknown) => { if (!controller.signal.aborted) setError(words(err)); },
      );
    };
    read();
    const timer = setInterval(() => {
      setNow(Date.now());
      read();
    }, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [took]);

  const refresh = useCallback(() => loadPhonePairing().then(took, (err: unknown) => setError(words(err))), [took]);
  const setAccountEnroll = useCallback((accountEnroll: AccountEnrollState) => {
    setState((s) => (s ? { ...s, accountEnroll } : s));
  }, []);

  return {
    state, devices: state?.devices ?? NONE, replaced: state?.replaced ?? NO_IDS, error, now, refresh, setAccountEnroll,
  };
}
