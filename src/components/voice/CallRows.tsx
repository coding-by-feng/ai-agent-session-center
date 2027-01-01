/**
 * CallRows — what you said on a call while its session was busy, in the CALL tab (Jan 2 2027).
 *
 *   NOT SENT YET · 3
 *   ≡ 1 Rename follows the call                     ✎ ✕    one row for each thing said
 *       ▣ screenshot-10-41.png                             the files that came with those words
 *   ≡ 2 Make the button blue                        ✎ ✕    ≡: drag, or ↑ ↓ while it has the focus
 *   [Queue all] [Send now]                     [＋ Add]
 *
 * Queue all puts every row in the session's Queue panel, switched on: they go one after another, each when a turn ends.
 * Send now gives them to the session as one message. Saying "queue it" or "send it" does the same. Nothing goes by
 * itself. A row on its way ("Sending…") can no longer be changed.
 */
import { useCallback, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { heldRows, movedIds, ROW_TEXT_MAX, type RowsTo, type SaidRow } from '../../../mobile/shell/src/saidRows';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useQueueDragReorder } from '@/hooks/useQueueDragReorder';
import type { DragRect } from '@/lib/queueDragReorder';
import { rowNumbers } from '@/lib/voice/rowNumbers';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import TextArea from '@/components/ui/TextArea';
import FileTypeIcon from '@/components/ui/FileTypeIcon';
import { EditIcon } from '@/components/ui/icons';
import { CallAddButton } from '@/components/voice/CallAddStrip';
import styles from '@/styles/modules/CallRows.module.css';

const SAVE_FIRST = 'Save or cancel your edit first';

interface CallRowsProps {
  rows: readonly SaidRow[];
  notice: string | null;
  sending: RowsTo | null;
  /** The call's key in the store; null: the current call. */
  callKey: string | null;
  /** ＋ Add goes to the current call only. */
  canAdd: boolean;
}

export default function CallRows({ rows, notice, sending, callKey, canAdd }: CallRowsProps) {
  const titleId = useId();
  const [editing, setEditing] = useState<string | null>(null);
  const held = heldRows(rows);
  const ids = held.map((r) => r.id);
  // An open editor's words are not in its row yet, so the rows can't go before it is saved or cancelled.
  const unsaved = held.some((r) => r.id === editing);
  const store = useVoiceCallStore.getState();

  const numbers = useMemo(() => rowNumbers(rows.filter((r) => !r.sending).map((r) => r.id)), [rows]);
  const els = useRef(new Map<number, HTMLElement>());
  const getRects = useCallback((): DragRect[] => numbers.list.flatMap((id) => {
    const r = els.current.get(id)?.getBoundingClientRect();
    return r ? [{ id, left: r.left, right: r.right, top: r.top, bottom: r.bottom }] : [];
  }), [numbers]);
  const getItemEl = useCallback((id: number) => els.current.get(id), []);
  const onReorder = useCallback((next: number[]) => {
    useVoiceCallStore.getState().reorderRows(next.map(numbers.idOf), callKey);
  }, [numbers, callKey]);
  const { draggingId, shifts, onPointerDown, scrollGuardRef } = useQueueDragReorder(numbers.list, getRects, onReorder, getItemEl);

  const onHandleKey = (e: KeyboardEvent, id: string): void => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const next = movedIds(ids, id, e.key === 'ArrowUp' ? -1 : 1);
    if (next !== ids) store.reorderRows(next, callKey);
  };

  return (
    <section className={styles.root} aria-labelledby={titleId}>
      <h3 className={styles.title} id={titleId}>Not sent yet · {rows.length}</h3>
      <ol className={styles.list} ref={scrollGuardRef} data-carry={draggingId !== null || undefined}>
        {rows.map((row, i) => {
          const n = numbers.of(row.id);
          const shift = shifts.get(n) ?? 0;
          return (
            <li
              key={row.id}
              ref={(el) => { if (el && !row.sending) els.current.set(n, el); else els.current.delete(n); }}
              className={styles.row}
              data-sending={row.sending || undefined}
              data-dragging={(draggingId === n && !row.sending) || undefined}
              style={shift === 0 ? undefined : { translate: `0 ${shift}px` }}
            >
              {row.sending ? <span className={styles.handle} aria-hidden="true" /> : (
                <span
                  className={styles.handle}
                  role="button"
                  tabIndex={0}
                  aria-label={`Move row ${i + 1}: up and down arrow keys`}
                  title="Drag to reorder"
                  onPointerDown={(e) => onPointerDown(e, n)}
                  onKeyDown={(e) => onHandleKey(e, row.id)}
                >
                  ≡
                </span>
              )}
              <span className={styles.number} aria-hidden="true">{i + 1}</span>
              <div className={styles.body}>
                {editing === row.id && !row.sending ? (
                  <RowEditor
                    text={row.text}
                    onSave={(text) => { setEditing(null); if (text !== row.text) store.editRow(row.id, text, callKey); }}
                    onCancel={() => setEditing(null)}
                  />
                ) : <p className={styles.text}>{row.text}</p>}
                {row.files.length > 0 && (
                  <ul className={styles.files} aria-label="Files with these words">
                    {row.files.map((f) => (
                      <li key={f.id} className={styles.file} title={f.name}>
                        <FileTypeIcon name={f.name} isDir={false} />
                        <span className={styles.fileName}>{f.name}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {row.sending ? <span className={styles.going}>Sending…</span> : editing !== row.id && (
                <span className={styles.actions}>
                  <IconButton size="sm" label="Edit" ariaLabel={`Edit row ${i + 1}`} onClick={() => setEditing(row.id)}><EditIcon /></IconButton>
                  <IconButton size="sm" label="Delete" ariaLabel={`Delete row ${i + 1}`} tone="danger" onClick={() => store.removeRow(row.id, callKey)}>✕</IconButton>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {notice && <p className={styles.notice} role="alert">{notice}</p>}
      <div className={styles.buttons}>
        {held.length > 0 && (
          <>
            <Button size="sm" variant="primary" disabled={sending !== null || unsaved} onClick={() => void store.sendRows('queue', callKey)} title={unsaved ? SAVE_FIRST : "Put them in the session's Queue panel"}>
              {sending === 'queue' ? 'Queuing…' : 'Queue all'}
            </Button>
            <Button size="sm" disabled={sending !== null || unsaved} onClick={() => void store.sendRows('session', callKey)} title={unsaved ? SAVE_FIRST : 'Send them to the session now, as one message'}>
              {sending === 'session' ? 'Sending…' : 'Send now'}
            </Button>
          </>
        )}
        {canAdd && <span className={styles.add}><CallAddButton size="sm" /></span>}
      </div>
    </section>
  );
}

/** Enter saves, Shift+Enter is a new line, Escape leaves it as it was. */
function RowEditor({ text, onSave, onCancel }: { text: string; onSave(text: string): void; onCancel(): void }) {
  const [value, setValue] = useState(text);
  const save = (): void => { if (value.trim()) onSave(value.trim()); };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
  };
  const onSubmit = (e: FormEvent): void => { e.preventDefault(); save(); };
  return (
    <form className={styles.editor} onSubmit={onSubmit}>
      <TextArea
        aria-label="What to send"
        value={value}
        rows={3}
        maxLength={ROW_TEXT_MAX}
        autoFocus
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className={styles.editorButtons}>
        <Button type="submit" size="sm" variant="primary" disabled={!value.trim()}>Save</Button>
        <Button size="sm" variant="quiet" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
