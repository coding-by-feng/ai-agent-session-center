/**
 * ProceedButton — the phone's one-tap Proceed (plan D2, Dec 19 2026): sends "proceed" to a session whose last answer
 * asks for it, through the Mac's confirmed prompt route (sendProceed, loaded on tap). The P goes away by itself when
 * the Mac clears `pendingProceedAt`.
 */
import { useState } from 'react';
import { proceedNow } from '@/lib/chat/proceedNow';
import styles from '@/styles/modules/mobile/Sessions.module.css';

export default function ProceedButton({ sessionId, title }: { sessionId: string; title: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={styles.proceed}
      aria-label={`Proceed: send “proceed” to ${title}`}
      aria-busy={busy || undefined}
      disabled={busy}
      data-testid={`session-proceed-${sessionId}`}
      onClick={() => {
        setBusy(true);
        void proceedNow(sessionId).finally(() => setBusy(false));
      }}
    >
      P
    </button>
  );
}
