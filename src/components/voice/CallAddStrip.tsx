/**
 * CallAddStrip — what goes with the next spoken question on a desktop voice call (Dec 8 2026, ＋ Add).
 *
 *   Goes with your next question:
 *   [▣ screenshot-14-11-02.png ✕] [▤ spec.pdf ✕] [◌ video.mov adding…]   [＋ Add]
 *
 *   Paste (⌘V) or drop files here · up to 10, 100 MB each            [＋ Add]   ← while nothing is added
 *
 * In the CALL tab under the call's header (the corner call panel covers the tab's bottom right). The tab itself takes
 * the paste and the drop (useCallAddTarget); this strip shows the chips and the file picker. `CallAddButton` is the
 * picker alone, for the corner panel.
 */
import { useId, useRef, type ChangeEvent } from 'react';
import { useVoiceCallStore, type CallAddedChip } from '@/stores/voiceCallStore';
import { CALL_ADD_MAX, addedSummary, pasteKeyLabel } from '@/lib/voice/callAdd';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import FileTypeIcon from '@/components/ui/FileTypeIcon';
import styles from '@/styles/modules/CallAdd.module.css';

/** ＋ Add: a hidden file input behind a Button, several files at once. */
export function CallAddButton({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const input = useRef<HTMLInputElement>(null);
  const onChange = (e: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(e.currentTarget.files ?? []);
    e.currentTarget.value = ''; // the same file can be picked again
    if (files.length > 0) void useVoiceCallStore.getState().addFiles(files);
  };
  return (
    <>
      <Button size={size} onClick={() => input.current?.click()} title="Add a file or picture for your next question">
        ＋ Add
      </Button>
      <input ref={input} type="file" multiple hidden onChange={onChange} aria-hidden="true" tabIndex={-1} data-testid="call-add-input" />
    </>
  );
}

function ChipView({ chip }: { chip: CallAddedChip }) {
  const { removeAdded } = useVoiceCallStore.getState();
  return (
    <li className={styles.chip} data-state={chip.state}>
      {chip.preview ? (
        <img className={styles.thumb} src={chip.preview} alt="" />
      ) : (
        <span className={styles.glyph} aria-hidden="true">
          {chip.state === 'uploading' ? <span className={styles.spinner} /> : <FileTypeIcon name={chip.name} isDir={false} />}
        </span>
      )}
      <span className={styles.body}>
        <span className={styles.name} title={chip.name}>{chip.name}</span>
        {chip.state === 'uploading' && <span className={styles.note}>adding…</span>}
        {chip.state === 'failed' && <span className={styles.error} role="alert">{chip.message}</span>}
      </span>
      <IconButton size="sm" label="Remove" ariaLabel={`Remove ${chip.name}`} onClick={() => removeAdded(chip.key)}>
        ✕
      </IconButton>
    </li>
  );
}

/** `bare`: only what was added; the rows above it (CallRows) hold ＋ Add. */
export default function CallAddStrip({ bare = false }: { bare?: boolean }) {
  const added = useVoiceCallStore((s) => s.added);
  const labelId = useId();
  return (
    <div className={bare && added.length === 0 ? undefined : styles.strip}>
      {added.length > 0 && <p className={styles.label} id={labelId}>Goes with your next question</p>}
      <div className={styles.row}>
        {added.length > 0 ? (
          <ul className={styles.chips} aria-labelledby={labelId}>
            {added.map((chip) => <ChipView key={chip.key} chip={chip} />)}
          </ul>
        ) : !bare && (
          <p className={styles.hint}>Paste ({pasteKeyLabel()}) or drop files here · up to {CALL_ADD_MAX}, 100 MB each</p>
        )}
        {!bare && <CallAddButton size="sm" />}
      </div>
      <p className={styles.srOnly} aria-live="polite">{addedSummary(added)}</p>
    </div>
  );
}
