/**
 * QuickReplyButton — P: a tap sends the quick reply ("proceed", or this phone's own; lib/chat/quickReply) and leaves the
 * draft alone; a hold edits it. It lights up when the last answer asks for it (Oct 23 2026).
 */
import { useId, useRef, type PointerEvent } from 'react';
import { QuickReplyIcon } from './chatIcons';
import styles from '@/styles/modules/mobile/Composer.module.css';

const HOLD_MS = 500;

export interface QuickReplyButtonProps {
  reply: string;
  /** Why it can't be sent now. It stays holdable. */
  blocked: string | null;
  /** The last answer asks for it. */
  asked: boolean;
  onSend: () => void;
  onEdit: () => void;
}

export const shortReply = (reply: string): string => (reply.length > 60 ? `${reply.slice(0, 59)}…` : reply);

export default function QuickReplyButton({ reply, blocked, asked, onSend, onEdit }: QuickReplyButtonProps) {
  const hintId = useId();
  const held = useRef<{ timer: ReturnType<typeof setTimeout> | null; fired: boolean }>({ timer: null, fired: false });
  const clearHold = () => {
    if (held.current.timer) clearTimeout(held.current.timer);
    held.current.timer = null;
  };
  const onHoldStart = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    held.current.fired = false;
    clearHold();
    held.current.timer = setTimeout(() => {
      held.current.fired = true;
      navigator.vibrate?.(10);
      onEdit();
    }, HOLD_MS);
  };
  const onClick = () => {
    clearHold();
    if (held.current.fired) {
      held.current.fired = false;
      return;
    }
    if (!blocked) onSend();
  };
  return (
    <>
      <button
        type="button"
        className={`${styles.tool} ${styles.optional}`}
        aria-label={`Send “${shortReply(reply)}”`}
        aria-describedby={hintId}
        aria-disabled={blocked ? true : undefined}
        onPointerDown={onHoldStart}
        onPointerUp={clearHold}
        onPointerLeave={clearHold}
        onPointerCancel={clearHold}
        onContextMenu={(e) => {
          e.preventDefault();
          clearHold();
          onEdit();
        }}
        onClick={onClick}
        data-pending={asked && !blocked ? 'true' : undefined}
        data-testid="composer-quick-reply"
      >
        <QuickReplyIcon />
      </button>
      <span id={hintId} className={styles.srOnly}>
        {blocked ? `${blocked}. ` : ''}{asked && !blocked ? 'The last answer asks you to proceed. ' : ''}Hold to change what it sends.
      </span>
    </>
  );
}
