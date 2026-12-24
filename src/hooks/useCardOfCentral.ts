// useCardOfCentral — a central's card in this window's session list, by central id (Dec 24 2026): a Call AASC call shows
// on the card of the Voice central that answers it. Follows the session list, as `centralCard` reads it.
import { useCallback } from 'react';
import { useSessionStore } from '@/stores/sessionStore';
import { centralCard } from '@/lib/sessionStrip';

export function useCardOfCentral(): (centralId: string) => string | undefined {
  const sessions = useSessionStore((s) => s.sessions);
  return useCallback((centralId: string) => centralCard(sessions.values(), centralId)?.sessionId, [sessions]);
}
