/**
 * QueueItemActions — what happened to a queued prompt, and what can be done with it (Dec 24 2026). One row for every
 * queue: the List, the Cards, the Lite Client's list and the phone's Info → Queue.
 *
 *   Typed, but Claude hasn’t taken it            only when there is something to say
 *   [Send again]  ✎  →  ⋯    🗑
 *
 * Send leads, filled while the prompt waits for the person. What is used now and then sits in More, by name. Delete
 * keeps its distance. It replaced seven small buttons side by side (▲ ▼ ★ SEND|⚡ NOW EDIT MOVE DEL).
 *
 * `line` (a List row) shows it while the row is pointed at or holds the focus, and always once it says something;
 * `touch` (a phone) always, with 44px targets and its own sheet behind More.
 */
import type { PointerEvent, ReactNode } from 'react';
import IconButton from '@/components/ui/IconButton';
import { EditIcon, MoreActionsIcon, MoveToSessionIcon } from '@/components/ui/icons';
import Menu, { type MenuSection } from '@/components/ui/Menu';
import TrashIcon from '@/components/ui/TrashIcon';
import { isSending, needsPerson } from '@/lib/queueStep';
import { sendHint, sendLabel, type QueueItemStatus } from '@/lib/sendQueueItem';
import type { QueueItem } from '@/stores/queueStore';
import styles from '@/styles/modules/QueueItemActions.module.css';
import { MOVE_TRIGGER_ATTR } from './QueueMovePicker';

export interface QueueItemActionsProps {
  /** The item as its row shows it (`asShown`: "Sending…" from the press on). */
  item: QueueItem;
  /** Its place in the list, from 1: every button says which prompt it is for. */
  number: number;
  status: QueueItemStatus | null;
  /** Why Send is off now, whatever the item (the agent asks something). A press says it. */
  blocked: string | null;
  /** Send presses Enter too; otherwise it only types. */
  enter: boolean;
  layout: 'card' | 'line' | 'touch';
  onSend: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /** Open the list of sessions to hand it to, hung off this button. Without it there is no such button. */
  onMoveTo?: (trigger: HTMLButtonElement) => void;
  /** That list is open. */
  moving?: boolean;
  /** What More holds: a menu, or (`onMore`) the phone's own sheet. */
  more?: MenuSection[];
  onMore?: () => void;
  /** One more button of the list's own, before More. */
  children?: ReactNode;
}

/** A menu is drawn elsewhere on the page, but its presses still reach the row it belongs to, which would start a drag. */
const keepMenuPresses = (e: PointerEvent<HTMLElement>) => {
  if (!e.currentTarget.contains(e.target as Node)) e.stopPropagation();
};

export default function QueueItemActions({
  item, number, status, blocked, enter, layout, onSend, onEdit, onDelete, onMoveTo, moving = false, more, onMore, children,
}: QueueItemActionsProps) {
  const sending = isSending(item);
  const label = sendLabel(item, enter);
  const moreLabel = `More for prompt ${number}`;
  return (
    <div className={styles.foot} data-layout={layout} data-noted={status ? '' : undefined} onPointerDown={keepMenuPresses}>
      <div aria-live="polite">
        {status && <p className={styles.status} data-tone={status.tone} data-testid="queue-item-status">{status.text}</p>}
      </div>
      <div className={styles.actions}>
        {/* aria-disabled, not disabled: the focus stays where the person pressed, and a press on a blocked one says why. */}
        <button
          type="button"
          className={styles.send}
          data-filled={needsPerson(item) || undefined}
          aria-label={`${label} prompt ${number}`}
          aria-disabled={sending || blocked !== null || undefined}
          aria-busy={sending || undefined}
          title={sending ? undefined : blocked ?? sendHint(item, enter)}
          onClick={sending ? undefined : onSend}
        >
          {label}
        </button>
        {/* One unit: where they don't fit beside Send, they go below it together. */}
        <div className={styles.icons}>
          <IconButton label="Edit" ariaLabel={`Edit prompt ${number}`} className={styles.icon} disabled={sending} onClick={onEdit}>
            <EditIcon />
          </IconButton>
          {onMoveTo && (
            <IconButton
              {...{ [MOVE_TRIGGER_ATTR]: item.id }}
              label="Move to another session"
              ariaLabel={`Move prompt ${number} to another session`}
              className={styles.icon}
              disabled={sending}
              aria-haspopup="listbox"
              aria-expanded={moving}
              onClick={(e) => onMoveTo(e.currentTarget)}
            >
              <MoveToSessionIcon />
            </IconButton>
          )}
          {children}
          {onMore ? (
            <IconButton label="More" ariaLabel={moreLabel} className={styles.icon} aria-haspopup="dialog" onClick={onMore}>
              <MoreActionsIcon />
            </IconButton>
          ) : more && (
            <Menu label={moreLabel} triggerLabel={moreLabel} triggerIcon={<MoreActionsIcon />} triggerClassName={styles.icon} sections={more} look="roomy" />
          )}
          <IconButton label="Delete" ariaLabel={`Delete prompt ${number}`} tone="danger" className={`${styles.icon} ${styles.delete}`} onClick={onDelete}>
            <TrashIcon />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
