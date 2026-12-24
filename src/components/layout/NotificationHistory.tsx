/**
 * NotificationHistory — the bell's History tab (Dec 21 2026): the Mac's record of every question, approval, proceed
 * ask, alert and finished turn, newest first by day, with how each one ended and on which device. Filters: kind and
 * computer (this Mac or a paired one). Read a page at a time (useNotificationHistory); text only, never markup.
 */
import { useMemo, useState } from 'react';
import type { NotificationKind, NotificationRecord } from '@/types/notification';
import { useAttentionStore } from '@/stores/attentionStore';
import { useNotificationHistory } from '@/hooks/useNotificationHistory';
import { clockLabel, endLabel, groupByDay, KIND_LABEL } from '@/lib/notificationHistory';
import NativeSelect, { type NativeSelectOption } from '@/components/ui/NativeSelect';
import Button from '@/components/ui/Button';
import styles from '@/styles/modules/AttentionBell.module.css';

const GLYPH: Record<NotificationKind, string> = { question: '?', approval: '!', proceed: 'P', alert: '⚠', finished: '✓' };
const GLYPH_CLASS: Record<NotificationKind, string> = {
  question: styles.glyphQuestion,
  approval: styles.glyphApproval,
  proceed: styles.glyphProceed,
  alert: styles.glyphAlert,
  finished: styles.glyphFinished,
};

type KindFilter = NotificationKind | 'all';

const KIND_OPTIONS: NativeSelectOption<KindFilter>[] = [
  { value: 'all', label: 'All kinds' },
  ...(Object.keys(KIND_LABEL) as NotificationKind[]).map((k) => ({ value: k, label: KIND_LABEL[k] })),
];

function HistoryRow({ record, showComputer }: { record: NotificationRecord; showComputer: boolean }) {
  const when = clockLabel(record.endedAt ?? record.raisedAt);
  const where = showComputer ? (record.computer ?? 'This Mac') : '';
  return (
    <li className={styles.row}>
      <span className={`${styles.glyph} ${GLYPH_CLASS[record.kind]}`} aria-hidden="true">{GLYPH[record.kind]}</span>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle} title={record.title}>
          <span className={styles.srOnly}>{KIND_LABEL[record.kind]}: </span>{record.title}
        </span>
        <span className={styles.rowDetail}>
          <span className={styles.detailText} title={record.detail}>{record.detail}</span>
        </span>
        <span className={styles.historyEnd}>{[where, when, endLabel(record)].filter(Boolean).join(' · ')}</span>
      </div>
    </li>
  );
}

export default function NotificationHistory() {
  const [kind, setKind] = useState<KindFilter>('all');
  const [computer, setComputer] = useState('all');
  const open = useAttentionStore((s) => s.records);
  const view = useNotificationHistory({
    ...(kind === 'all' ? {} : { kind }),
    ...(computer === 'all' ? {} : { computer }),
  });
  const [now] = useState(() => Date.now());

  // The computers this window has heard of: those with something open now, and those in the pages read.
  const computers = useMemo(() => {
    const names = new Map<string, string>();
    for (const r of [...open, ...view.records]) if (r.computerId) names.set(r.computerId, r.computer ?? 'Another computer');
    return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [open, view.records]);
  const computerOptions: NativeSelectOption[] = [
    { value: 'all', label: 'All computers' },
    { value: 'local', label: 'This Mac' },
    ...computers.map(([id, name]) => ({ value: id, label: name })),
  ];
  const showComputer = computers.length > 0 || computer !== 'all';
  const days = groupByDay(view.records, now);

  return (
    <div className={styles.history}>
      <div className={styles.historyFilters}>
        <NativeSelect aria-label="Kind" value={kind} onChange={setKind} options={KIND_OPTIONS} />
        {showComputer && <NativeSelect aria-label="Computer" value={computer} onChange={setComputer} options={computerOptions} />}
      </div>
      {view.error ? (
        <div className={styles.historyNote} role="alert">
          <span>{view.error}</span>
          <Button size="sm" onClick={view.reload}>Retry</Button>
        </div>
      ) : view.records.length === 0 ? (
        <p className={styles.empty}>{view.loading ? 'Loading…' : 'Nothing recorded yet'}</p>
      ) : (
        <>
          {days.map((day) => (
            <section key={day.label} aria-label={day.label}>
              <div className={styles.panelHead}>{day.label}</div>
              <ul className={styles.list}>
                {day.records.map((r) => <HistoryRow key={r.id} record={r} showComputer={showComputer} />)}
              </ul>
            </section>
          ))}
          {view.more && (
            <div className={styles.historyMore}>
              <Button size="sm" variant="quiet" onClick={view.loadMore} disabled={view.loading}>
                {view.loading ? 'Loading…' : 'Load older'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
