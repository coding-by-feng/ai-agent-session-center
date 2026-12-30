/**
 * CloudNotice — one line over Projects while AASC Cloud can't be used: what is wrong, and one button.
 * Nothing while it works. It took the place of the "Cloud · offline" bar and the amber note under the
 * filters, which said the same thing twice (Dec 30 2026).
 */
import Button from '@/components/ui/Button';
import { useCloudSession } from './cloudSession';
import { cloudNotice } from './cloudNoticeText';
import styles from '@/styles/modules/CloudResources.module.css';

export default function CloudNotice({ onConnect }: { onConnect: () => void }) {
  const session = useCloudSession();
  const notice = cloudNotice(session);
  if (!notice) return null;
  return (
    <div
      className={notice.tone === 'warning' ? `${styles.notice} ${styles.noticeWarning}` : styles.notice}
      role={session.error ? 'alert' : 'status'}
    >
      <p>
        <strong>{notice.title}</strong> {notice.hint}
      </p>
      <Button
        size="sm"
        disabled={session.checking}
        aria-busy={session.checking || undefined}
        onClick={() => (notice.action === 'connect' ? onConnect() : session.refresh(true))}
      >
        {session.checking ? 'Checking…' : notice.label}
      </Button>
    </div>
  );
}
