/**
 * SessionSummaryCard — the top of a session's Info (Dec 25 2026): what the desktop's header says, in one card.
 *
 *   (◉)  Working · 1h 36m
 *        storefront  ■ Backend
 *   Behind the new-checkout flag until QA signs off      ✎
 *   Context   5-hour   Weekly   Disk free
 *   46%       42%      19%      212 GB
 *   ▬▬▬       ▬▬       ▬        ▬▬▬
 *   Last typed from MacBook
 */
import type { CSSProperties } from 'react';
import type { Session } from '@/types';
import { StatusRing } from '../../kit';
import { RenameIcon } from '../../phoneIcons';
import { useRoomStore } from '@/stores/roomStore';
import { useControlBaton } from '@/hooks/useControlBaton';
import { useSessionDisk } from '@/hooks/useSessionDisk';
import { useClock } from '@/lib/chat/clock';
import { formatRunTime, infoGauges, type InfoGauge } from '@/lib/chat/sessionInfoModel';
import { faultMark, isCompacting, isFinishingUp, phoneStatus } from '@/lib/chat/phoneStatus';
import { roomColor } from '@/lib/roomColor';
import { statusOrCompacting } from '@/lib/sessionStatusStyle';
import styles from '@/styles/modules/mobile/SessionSummary.module.css';

function Gauge({ gauge: { label, value, pct, tone, note } }: { gauge: InfoGauge }) {
  const filled = Math.round(Math.min(100, Math.max(0, pct)));
  return (
    <div className={styles.gauge} data-tone={tone}>
      <span className={styles.gaugeLabel}>{label}</span>
      <span className={styles.gaugeValue}>{value}</span>
      <span
        className={styles.bar}
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={filled}
        aria-valuetext={note ? `${value}, ${note}` : value}
      >
        <span className={styles.fill} style={{ '--filled': `${filled}%` } as CSSProperties} />
      </span>
      {note && <span className={styles.gaugeNote}>{note}</span>}
    </div>
  );
}

function LastTyped({ sessionId }: { sessionId: string }) {
  const baton = useControlBaton(sessionId);
  // Every device drives directly (Oct 2026: no Ask / Take / Release), so this only says who typed last.
  const last = baton.mode === 'driver' ? 'this phone' : baton.holder?.label ?? null;
  return last ? <p className={styles.lastTyped}>Last typed from {last}</p> : null;
}

export default function SessionSummaryCard({ session, onRemark }: { session: Session; onRemark: () => void }) {
  const { sessionId } = session;
  const now = useClock();
  const room = useRoomStore((s) => s.rooms.find((r) => r.sessionIds.includes(sessionId)));
  const { disk } = useSessionDisk(sessionId);
  const gauges = infoGauges(session, now, disk);
  const finishing = isFinishingUp(session, now);
  const status = phoneStatus(session.status, faultMark(session), isCompacting(session), finishing).label;
  const remark = session.remark?.trim();
  return (
    <section className={styles.card} aria-label="Summary">
      <div className={styles.head}>
        <StatusRing status={finishing ? 'working' : statusOrCompacting(session)} interrupted={faultMark(session)} />
        <div className={styles.headText}>
          <p className={styles.status}>{status} · {formatRunTime(session, now)}</p>
          {(session.projectName || room) && (
            <p className={styles.where}>
              {session.projectName && <span className={styles.whereName}>{session.projectName}</span>}
              {room && (
                <span className={styles.room} style={{ '--room-color': roomColor(room) } as CSSProperties}>
                  <span className={styles.roomDot} aria-hidden="true" />
                  <span className={styles.whereName}>{room.name}</span>
                </span>
              )}
            </p>
          )}
        </div>
      </div>
      <button type="button" className={styles.remark} onClick={onRemark} aria-label={remark ? `Remark: ${remark}. Edit` : 'Add a remark'}>
        <span className={remark ? styles.remarkText : styles.remarkNone}>{remark || 'Add a remark'}</span>
        <RenameIcon width={16} height={16} />
      </button>
      {gauges.length > 0 && (
        <div className={styles.gauges}>
          {gauges.map((g) => <Gauge key={g.key} gauge={g} />)}
        </div>
      )}
      <LastTyped sessionId={sessionId} />
    </section>
  );
}
