/**
 * ComposerChips — what is going on, as icons and numbers: the work time, the queue, this turn's agents, how full the
 * conversation is, and a plan limit once it is high (85%). Under the box on the phone (Oct 30 2026); in the box's own
 * toolbar on the desktop Formatted view (Dec 11 2026), which also names the model there.
 *
 * On the phone the model and the effort are under the session's name at the top, and one tap away in ◔'s sheet
 * (Dec 24 2026): with them this row cut them off.
 */
import { useId } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import type { QueueItem } from '@/stores/queueStore';
import { agentProgress } from '@/lib/agentFlow';
import { describeUsage } from '@/lib/chat/usageModel';
import { useClock } from '@/lib/chat/clock';
import { parsePhonePath } from '@/lib/chat/phoneRoutes';
import WorkingChip from './WorkingChip';
import { AgentsDoneIcon, AgentsIcon, ContextRing, QueueIcon } from './chatIcons';
import styles from '@/styles/modules/mobile/Composer.module.css';

function openQueue(sessionId: string): void {
  const path = `/sessions/${sessionId}/info/queue`;
  const nav = usePhoneNavStore.getState();
  if (parsePhonePath(path)) nav.push(path);
  else nav.switchTab('queue');
}

/** How many prompts wait. One the agent didn't take, or whose photo is missing, colours it and is said. */
function QueueChip({ sessionId, items }: { sessionId: string; items: readonly QueueItem[] }) {
  if (items.length === 0) return null;
  const stuck = items.filter((it) => it.send && it.send.state !== 'sending').length;
  return (
    <button
      type="button"
      className={`${styles.chip} ${styles.queueChip}`}
      data-stuck={stuck > 0 ? '' : undefined}
      onClick={() => openQueue(sessionId)}
      aria-label={`${items.length} queued${stuck > 0 ? `, ${stuck} not sent` : ''}: open this session’s queue`}
    >
      <QueueIcon /> <span>{items.length}</span>
    </button>
  );
}

/** This turn's agents (Nov 8 2026): "2/5" finished while any work, then a tick with how many there were. */
function AgentsChip({ sessionId }: { sessionId: string }) {
  const { running, finished, total } = useSessionStore(useShallow((s) => agentProgress(s.sessions.get(sessionId), s.sessions)));
  if (total === 0) return null;
  const working = running > 0;
  const label = working
    ? `${running} agent${running === 1 ? '' : 's'} running, ${finished} of ${total} finished: open Agents`
    : `${total === 1 ? 'The agent' : `All ${total} agents`} finished: open Agents`;
  return (
    <button
      type="button"
      className={`${styles.chip} ${styles.agentsChip}`}
      data-state={working ? 'running' : 'done'}
      onClick={() => usePhoneNavStore.getState().showSegment(sessionId, 'agents', true)}
      aria-label={label}
    >
      {working ? <AgentsIcon /> : <AgentsDoneIcon />}
      <span>{working ? `${finished}/${total}` : total}</span>
    </button>
  );
}

export interface ComposerChipsProps {
  session: Session;
  queue: readonly QueueItem[];
  /** "Opus 5.5 · high", when known. */
  modelLabel: string | null;
  /** Why the model can't be changed now. */
  modelBlocked?: string;
  /** Open the usage sheet. */
  onUsage: () => void;
  /** Desktop: the model is a chip too, which opens its sheet. */
  onModel?: () => void;
}

export default function ComposerChips({ session, queue, modelLabel, modelBlocked, onUsage, onModel }: ComposerChipsProps) {
  const reasonId = useId();
  const usage = describeUsage(session, useClock());
  const context = usage.chip?.context ?? null;
  const high = usage.chip?.planHigh ? usage.chip.planText : null;
  // With nothing measured yet the ring still opens the sheet, for the model.
  const ring = context || high || (modelLabel && !onModel);
  return (
    <>
      <WorkingChip session={session} />
      <QueueChip sessionId={session.sessionId} items={queue} />
      <AgentsChip sessionId={session.sessionId} />
      {onModel && modelLabel && (
        <button
          type="button"
          className={`${styles.chip} ${styles.modelChip}`}
          onClick={() => { if (!modelBlocked) onModel(); }}
          aria-label={`Model ${modelLabel}: change`}
          aria-disabled={modelBlocked ? true : undefined}
          aria-describedby={modelBlocked ? reasonId : undefined}
        >
          <span className={styles.modelText}>{modelLabel}</span>
          {modelBlocked && <span id={reasonId} className={styles.srOnly}>{modelBlocked}</span>}
        </button>
      )}
      {ring && (
        <button
          type="button"
          className={`${styles.chip} ${styles.usageChip}`}
          onClick={onUsage}
          aria-label={`${usage.ariaLabel}${modelLabel ? ` Model ${modelLabel}.` : ''} Show details.`}
          aria-haspopup="dialog"
        >
          <span className={styles.context} data-level={context?.level}>
            <ContextRing pct={context?.pct ?? 0} />{context && <> {context.pctText}</>}
          </span>
          {high && <span className={styles.planPart}>{high}</span>}
        </button>
      )}
    </>
  );
}
