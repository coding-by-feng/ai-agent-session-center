/**
 * What a queue row says about its item's timing: loop or schedule, when it fires next, its chain and how often it ran.
 * Shared by the List and the Card layout. A plain one-off has nothing to say.
 */
import { useNow } from '@/hooks/useNow';
import {
  currentChainStep, describeNextFire, formatInterval, isBeforeDailyStart, isExecuting, isItemInQuietHours, itemType,
  totalChainSteps,
} from '@/lib/queueScheduler';
import { parseHHMM } from '@/lib/timePicker';
import type { ExcludeWindow, QueueItem } from '@/types/queue';
import { ClockIcon, LoopIcon } from '@/components/ui/icons';
import styles from '@/styles/modules/Terminal.module.css';

/** A loop counts down by the second; a schedule shows its fixed time. */
const LOOP_TICK_MS = 1_000;
const SCHEDULE_TICK_MS = 30_000;

type Windows = ExcludeWindow[] | undefined;

/** "09:00" as "9:00 AM". */
function formatClampDisplay(hhmm: string | undefined): string {
  const parts = parseHHMM(hhmm);
  if (!parts) return hhmm ?? '';
  return `${parts.hour}:${String(parts.minute).padStart(2, '0')} ${parts.ampm}`;
}

/** Its own component, so only this line is drawn again each second. */
function NextFire({ item, windows }: { item: QueueItem; windows: Windows }) {
  const now = useNow(itemType(item) === 'loop' ? LOOP_TICK_MS : SCHEDULE_TICK_MS);
  // A loop silenced by its own or the session's quiet hours, or by its daily start, must not say "due now".
  const silenced = isItemInQuietHours(item, windows, now)
    ? 'in quiet hours'
    : isBeforeDailyStart(item, now) ? `waits until ${formatClampDisplay(item.firstFireOfDay)} today` : null;
  if (silenced) return <span className={`${styles.queueNextFire} ${styles.queueNextFirePaused}`}>— {silenced} —</span>;
  return <span className={styles.queueNextFire}>{describeNextFire(item, now)}</span>;
}

export default function QueueItemMeta({ item, windows }: { item: QueueItem; windows: Windows }) {
  const type = itemType(item);
  const before = item.beforeChain?.length ?? 0;
  const after = item.afterChain?.length ?? 0;
  const chained = before + after > 0;
  const executing = isExecuting(item);
  // Every paused row says so (Oct 21 2026: a paused one-off said nothing); a chained one-off shows its chain, no time.
  if (type === 'once' && !chained && !item.disabled) return null;
  const chain = [before > 0 && `${before} before`, after > 0 && `${after} after`].filter(Boolean).join(' · ');
  return (
    <span className={styles.queueItemMeta}>
      {type === 'loop' && (
        <span className={`${styles.queueTypeChip} ${styles.queueTypeChipLoop}`}>
          <LoopIcon width={10} height={10} />{item.intervalMs ? formatInterval(item.intervalMs) : 'loop'}
        </span>
      )}
      {type === 'schedule' && (
        <span className={`${styles.queueTypeChip} ${styles.queueTypeChipSchedule}`}><ClockIcon width={10} height={10} />sched</span>
      )}
      {item.disabled ? (
        <span className={styles.queuePausedChip} data-paused-chip="">Paused</span>
      ) : executing ? (
        <span className={styles.queueNextFire}>step {currentChainStep(item)}/{totalChainSteps(item)}</span>
      ) : type !== 'once' && <NextFire key={type} item={item} windows={windows} />}
      {/* On a one-off this leads the line, so it opens without a separator. */}
      {chained && !executing && !item.disabled && (
        <span className={styles.queueNextFire}>{type === 'once' ? chain : `· ${chain}`}</span>
      )}
      {(item.totalFires ?? 0) > 0 && <span className={styles.queueNextFire}>· {item.totalFires}×</span>}
    </span>
  );
}
