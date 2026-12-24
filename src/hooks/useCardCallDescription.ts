// useCardCallDescription — a session card's call state for its accessible description (Dec 24 2026): "in a call",
// "call paused", "call waiting for you"… or null with no open call (and always in Lite, which has no calls UI). The
// card's 📞 mark is aria-hidden; this is what a screen reader hears instead.
import { IS_LITE } from '@/lib/edition';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { cardCallDescription, cardCallOf } from '@/lib/voice/callPresence';
import type { Session } from '@/types';

export function useCardCallDescription(session: Pick<Session, 'sessionId' | 'central' | 'status'>): string | null {
  // A string selector: the card re-renders on a change of its call's state, not on every transcript line.
  return useVoiceCallStore((s) => {
    if (IS_LITE) return null;
    const call = cardCallOf(s.calls, session);
    return call ? cardCallDescription(call) : null;
  });
}
