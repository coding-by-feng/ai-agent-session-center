/**
 * useCallHistory — a session's saved calls (Dec 15 2026, lib/voice/callHistoryApi.ts), read when the session changes,
 * when a call here ends, and when the window regains focus (a phone's call ends without this window knowing).
 * `sessionId` 'central' reads the Voice central's calls; null reads nothing.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@/types';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { listSavedCalls, type SavedCall } from '@/lib/voice/callHistoryApi';

export interface CallHistory {
  calls: SavedCall[];
  unreviewed: number;
  reload: () => void;
}

export function useCallHistory(sessionId: string | 'central' | null): CallHistory {
  const [state, setState] = useState<{ key: string | null; calls: SavedCall[] }>({ key: null, calls: [] });
  const [tick, setTick] = useState(0);
  const phase = useVoiceCallStore((s) => s.phase);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (sessionId === null) return undefined;
    let cancelled = false;
    void listSavedCalls(sessionId).then((calls) => {
      if (!cancelled) setState({ key: sessionId, calls });
    });
    return () => { cancelled = true; };
  }, [sessionId, tick, phase]);

  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  const calls = state.key === sessionId ? state.calls : [];
  return { calls, unreviewed: calls.filter((c) => c.reviewedAt === null).length, reload };
}

/** Which calls a session's card lists: the Voice central's own card lists the Voice-central calls ('central'). */
export function callHistoryKey(session: Pick<Session, 'sessionId' | 'central'> | undefined, voiceCentralId: string | null): string | 'central' | null {
  if (!session) return null;
  return session.central && session.central.centralId === voiceCentralId ? 'central' : session.sessionId;
}

let voiceCentral: Promise<string | null> | null = null;

/** The Voice central's id (`/api/voice/status`), read once per page: its card's CALL tab lists the Voice-central calls. */
export function useVoiceCentralId(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    voiceCentral ??= fetch('/api/voice/status')
      .then(async (res) => (res.ok ? ((await res.json()) as { data?: { brain?: { centralId?: unknown } } }).data?.brain?.centralId : null))
      .then((v) => (typeof v === 'string' ? v : null))
      .catch(() => null);
    let cancelled = false;
    void voiceCentral.then((v) => { if (!cancelled) setId(v); });
    return () => { cancelled = true; };
  }, []);
  return id;
}
