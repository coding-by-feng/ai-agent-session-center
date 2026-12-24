/**
 * InboxHistory — the phone Inbox's History (Dec 21 2026): the Mac's record of what asked for you and how each one
 * ended (answered on which device, moved on, dismissed, expired, finished), newest first by day. The same record as
 * the desktop bell's History (useNotificationHistory), cut by the Mac to the sessions this phone may see.
 */
import { useState } from 'react';
import type { NotificationKind, NotificationRecord } from '@/types/notification';
import { Button, EmptyState } from '../kit';
import { InboxTabIcon } from '../kit/kitIcons';
import { BellIcon, DoneIcon, QuestionIcon, WarningIcon } from './chatIcons';
import { useNotificationHistory } from '@/hooks/useNotificationHistory';
import { clockLabel, endLabel, groupByDay, KIND_LABEL } from '@/lib/notificationHistory';
import styles from '@/styles/modules/mobile/Inbox.module.css';

/** The Inbox row tones (data-kind): a proceed ask reads as an approval. */
const TONE: Record<NotificationKind, string> = {
  question: 'question', approval: 'approval', proceed: 'approval', alert: 'alert', finished: 'finished',
};
const ICON: Record<NotificationKind, React.ReactNode> = {
  question: <QuestionIcon />, approval: <WarningIcon />, proceed: <WarningIcon />, alert: <BellIcon />, finished: <DoneIcon />,
};

function Row({ record }: { record: NotificationRecord }) {
  const ended = endLabel(record);
  return (
    <li className={styles.item} data-kind={TONE[record.kind]} data-testid="inbox-history-item">
      <div className={styles.main}>
        <span className={styles.kind} data-kind={TONE[record.kind]} aria-hidden="true">{ICON[record.kind]}</span>
        <span className={styles.text}>
          <span className={styles.head}>
            <span className={styles.title}>
              <span className={styles.srOnly}>{KIND_LABEL[record.kind]}: </span>{record.title}
            </span>
            <span className={styles.age}>· {clockLabel(record.endedAt ?? record.raisedAt)}</span>
          </span>
          <span className={styles.historyLine}>{record.detail}</span>
          {ended && <span className={styles.historyEnd}>{ended}</span>}
        </span>
      </div>
    </li>
  );
}

export default function InboxHistory() {
  const view = useNotificationHistory({});
  const [now] = useState(() => Date.now());

  if (view.error) {
    return (
      <EmptyState
        icon={<InboxTabIcon />}
        title="History could not be read"
        message={view.error}
        action={<Button onClick={view.reload}>Retry</Button>}
      />
    );
  }
  if (view.records.length === 0) {
    return view.loading
      ? <EmptyState live title="Loading…" />
      : <EmptyState icon={<InboxTabIcon />} title="Nothing recorded yet" />;
  }
  return (
    <>
      {groupByDay(view.records, now).map((day) => (
        <section key={day.label} aria-label={day.label}>
          <h2 className={styles.historyDay}>{day.label}</h2>
          <ul className={styles.list}>
            {day.records.map((r) => <Row key={r.id} record={r} />)}
          </ul>
        </section>
      ))}
      {view.more && (
        <div className={styles.historyMore}>
          <Button small variant="plain" onClick={view.loadMore} loading={view.loading} loadingLabel="Loading older">
            Load older
          </Button>
        </div>
      )}
    </>
  );
}
