import { useEffect, useState } from 'react';
import { useWsStore } from '@/stores/wsStore';
import styles from '@/styles/modules/ReconnectingNotice.module.css';

/** A wake from sleep or a quick server restart reconnects sooner than this; no flicker for those. */
export const NOTICE_AFTER_MS = 3_000;

function Notice() {
  const [due, setDue] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), NOTICE_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!due) return null;
  return (
    <p className={styles.notice} role="status">
      <strong>Reconnecting to AASC…</strong> What you see is from the last update.
    </p>
  );
}

/**
 * The dashboard lost its server (Jan 2 2027): without this, the last list and terminal looked live. The phone
 * app has its own banner (mobile/screens/ConnectionBanner.tsx).
 */
export default function ReconnectingNotice() {
  const gone = useWsStore((s) => !s.connected && s.snapshotReceived);
  return gone ? <Notice /> : null;
}
