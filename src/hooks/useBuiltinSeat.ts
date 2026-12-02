/**
 * useBuiltinSeat — one built-in session (server/mcp/builtinSeats.ts) as a window sees it: its card when it runs, and
 * `open`, which opens that card or starts the agent first. The server decides there is only one.
 */
import { useCallback } from 'react';
import { create } from 'zustand';
import { useMcpStore } from '@/stores/mcpStore';
import { useSessionStore } from '@/stores/sessionStore';
import { showToast } from '@/components/ui/ToastContainer';
import { centralCard } from '@/lib/sessionStrip';
import { IS_LITE } from '@/lib/edition';
import type { BuiltinSeatId } from '@/types';

export const SEAT_NAMES: Record<BuiltinSeatId, string> = { global: 'Global', agenda: 'Agenda' };

/** Shared, so the strip and the AGENDA tab show one state. */
export const useSeatStarts = create<{ starting: Partial<Record<BuiltinSeatId, boolean>>; errors: Partial<Record<BuiltinSeatId, string>> }>(
  () => ({ starting: {}, errors: {} }),
);

/** May this window start one? Only this Mac's own, with central sessions on, in the Full edition. */
export function useBuiltinSeatsOffered(): boolean {
  return useMcpStore((s) => s.available === true) && !IS_LITE;
}

async function requestStart(seat: BuiltinSeatId): Promise<string | null> {
  if (useSeatStarts.getState().starting[seat]) return null;
  const put = (starting: boolean, error?: string): void =>
    useSeatStarts.setState((s) => ({
      starting: { ...s.starting, [seat]: starting },
      errors: { ...s.errors, [seat]: error },
    }));
  put(true);
  try {
    const res = await fetch(`/api/mcp/builtin/${seat}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: true }),
    });
    const body = (await res.json().catch(() => ({}))) as { sessionId?: unknown; error?: unknown };
    if (res.ok && typeof body.sessionId === 'string') {
      put(false);
      return body.sessionId;
    }
    put(false, typeof body.error === 'string' ? body.error : 'AASC refused to start it.');
  } catch {
    put(false, 'AASC could not be reached.');
  }
  showToast(`${SEAT_NAMES[seat]} did not start: ${useSeatStarts.getState().errors[seat]}`, 'error', 6000);
  return null;
}

export function useBuiltinSeat(seat: BuiltinSeatId) {
  const centralId = useMcpStore((s) => [...s.centrals.values()].find((c) => c.builtin === seat)?.centralId);
  // A string, so this re-renders only when the seat's card changes, not with every session update.
  const sessionId = useSessionStore((s) => {
    if (centralId === undefined) return null;
    const card = centralCard(s.sessions.values(), centralId);
    return card?.terminalId && card.status !== 'ended' ? card.sessionId : null;
  });
  const starting = useSeatStarts((s) => s.starting[seat] === true);
  const error = useSeatStarts((s) => s.errors[seat]);
  const open = useCallback(async (): Promise<string | null> => sessionId ?? requestStart(seat), [sessionId, seat]);
  return { sessionId, starting, error, open };
}
