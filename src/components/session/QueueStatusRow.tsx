/** The queue's automation line, shown while it holds a loop or a schedule: what they are doing, and the switches they obey. */
import type { ReactNode } from 'react';
import { useNow } from '@/hooks/useNow';
import { isBeforeDailyStart, isExecuting, isItemInQuietHours, itemType } from '@/lib/queueScheduler';
import { isSendableStatus } from '@/lib/sendableStatus';
import { useQueueStore, type QueueAutomationConfig, type QueueItem } from '@/stores/queueStore';
import { ClockIcon, LoopIcon, PauseIcon } from '@/components/ui/icons';
import styles from '@/styles/modules/Terminal.module.css';

const LOOP_TICK_MS = 1_000;
const SCHEDULE_TICK_MS = 30_000;

/** Said after "Loop active", so it doesn't claim more than runs: which of the timed items are silent now. */
function silentNow(items: readonly QueueItem[], config: QueueAutomationConfig, now: number): string {
  const on = items.filter((it) => !it.disabled);
  const paused = items.filter((it) => it.disabled && itemType(it) !== 'once').length;
  const parts = [
    on.some((it) => isItemInQuietHours(it, config.loopExcludeWindows, now)) && 'in quiet hours',
    on.some((it) => isBeforeDailyStart(it, now)) && 'waiting for daily start',
    paused > 0 && `${paused} paused`,
  ].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** What the timed items are doing. A due one that a switch holds back says which switch. */
function headline(items: readonly QueueItem[], config: QueueAutomationConfig, status: string, now: number): { icon: ReactNode; text: string } {
  const clock = <ClockIcon width={10} height={10} />;
  if (config.paused) return { icon: <PauseIcon width={10} height={10} />, text: 'Paused' };
  const due = items.some((it) => isExecuting(it) || (itemType(it) !== 'once' && (it.nextFireAt ?? 0) <= now));
  if (due && config.skipWhenPrompting && status === 'prompting') {
    return { icon: clock, text: 'Holding fire — session is mid-prompt (skip-prompting on)' };
  }
  if (due && config.idleGuard && !isSendableStatus(status)) {
    return { icon: clock, text: `Waiting for session to be idle (status: ${status})` };
  }
  const silent = silentNow(items, config, now);
  return items.some((it) => itemType(it) === 'loop')
    ? { icon: <LoopIcon width={10} height={10} />, text: `Loop active${silent}` }
    : { icon: clock, text: `Scheduler armed${silent}` };
}

function Toggle({ on, title, onClick, children }: { on: boolean; title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button className={`${styles.queueStatusToggle}${on ? ` ${styles.queueStatusToggleOn}` : ''}`} onClick={onClick} title={title}>
      {children}
    </button>
  );
}

interface QueueStatusRowProps {
  sessionId: string;
  status: string;
  items: readonly QueueItem[];
  config: QueueAutomationConfig;
  onQuietHours: () => void;
}

export default function QueueStatusRow({ sessionId, status, items, config, onQuietHours }: QueueStatusRowProps) {
  const now = useNow(items.some((it) => itemType(it) === 'loop') ? LOOP_TICK_MS : SCHEDULE_TICK_MS);
  const { setPaused, setIdleGuard, setSkipWhenPrompting, setAutoResume } = useQueueStore.getState();
  const { paused, idleGuard, skipWhenPrompting, autoResume } = config;
  const quietHours = config.loopExcludeWindows?.length ?? 0;
  const { icon, text } = headline(items, config, status, now);
  return (
    <div className={styles.queueStatusRow}>
      <span className={styles.queueGlyphLabel}>{icon}{text}</span>
      <Toggle on={paused} onClick={() => setPaused(sessionId, !paused)}
        title={paused ? 'Resume automation' : 'Pause all loop/schedule firing'}>
        {paused ? 'Resume' : 'Pause'}
      </Toggle>
      <Toggle on={idleGuard} onClick={() => setIdleGuard(sessionId, !idleGuard)}
        title={idleGuard
          ? 'Idle-guard ON — loop/schedule items wait for the session to be idle before firing'
          : 'Idle-guard OFF — loop/schedule items fire at their scheduled time regardless of session state'}>
        Idle-guard {idleGuard ? 'on' : 'off'}
      </Toggle>
      <Toggle on={skipWhenPrompting} onClick={() => setSkipWhenPrompting(sessionId, !skipWhenPrompting)}
        title={skipWhenPrompting
          ? 'Skip-when-prompting ON — pause fires the moment the CLI is mid-prompt-submit, even if idle-guard is off'
          : 'Skip-when-prompting OFF — fire even while the session is processing a fresh prompt (NOT recommended)'}>
        Skip-prompting {skipWhenPrompting ? 'on' : 'off'}
      </Toggle>
      <Toggle on={autoResume} onClick={() => setAutoResume(sessionId, !autoResume)}
        title={autoResume
          ? `Auto-resume ON — if a turn dies on an API/network error, send a continuation prompt (up to ${config.resumeMaxRetries}× per 30 min, with backoff)`
          : 'Auto-resume OFF — a turn killed by an API or network error stays parked until you continue it yourself'}>
        🩺 Auto-resume {autoResume ? 'on' : 'off'}
      </Toggle>
      <Toggle on={quietHours > 0} onClick={onQuietHours}
        title="Edit session-wide quiet hours — pause time ranges that apply to all loops in this session">
        ⏰ Quiet hours{quietHours > 0 ? ` (${quietHours})` : ''}
      </Toggle>
    </div>
  );
}
