/**
 * FixWords — correct a misheard word on one of your call lines (Dec 8 2026).
 *
 *   ┌ You                 18:22 ┐        ✎ opens, under the words:
 *   │ open agent manger         │        Written   [agent manger ]   your selection, or empty
 *   │                       [✎] │        You said  [agent-manager]
 *   └───────────────────────────┘                    [Save] [Cancel]
 *
 * Saving keeps a global correction (POST /api/voice/memory/correction): later calls and dictation expect the word
 * (server contextPack.ts), and the Voice central maps it. The line itself is not rewritten: it is what was heard.
 */
import { plainError } from '@/lib/requestJson';
import { useId, useState, type FormEvent } from 'react';
import IconButton from '@/components/ui/IconButton';
import TextInput from '@/components/ui/TextInput';
import Button from '@/components/ui/Button';
import { saveCorrection } from '@/lib/callMemoryClient';
import styles from '@/styles/modules/CallTranscript.module.css';

/** The words selected inside this line, when the person selected some before opening the form. */
function selectedIn(line: string): string {
  const picked = typeof window !== 'undefined' ? (window.getSelection()?.toString() ?? '').trim() : '';
  return picked && line.includes(picked) ? picked : '';
}

export default function FixWords({ line }: { line: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [heard, setHeard] = useState('');
  const [meant, setMeant] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const start = (): void => {
    setHeard(selectedIn(line));
    setMeant('');
    setNote(null);
    setOpen(true);
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const h = heard.trim();
    const m = meant.trim();
    if (!h || !m || busy) return;
    setBusy(true);
    try {
      await saveCorrection(h, m);
      setOpen(false);
      setNote({ ok: true, text: `Saved. Calls will expect “${m}”.` });
    } catch (err) {
      setNote({ ok: false, text: plainError(err instanceof Error ? err.message : 'Could not save that') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.fixWrap}>
      {!open && (
        <IconButton label="Fix misheard words" description="Teach AASC what you said, for later calls." size="sm" onClick={start}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
        </IconButton>
      )}
      {open && (
        <form className={styles.fix} onSubmit={submit} aria-label="Fix misheard words">
          <label className={styles.fixField} htmlFor={`${id}-heard`}>
            <span>Written</span>
            <TextInput id={`${id}-heard`} value={heard} onChange={(e) => setHeard(e.target.value)} placeholder="the wrong words" maxLength={160} autoFocus />
          </label>
          <label className={styles.fixField} htmlFor={`${id}-meant`}>
            <span>You said</span>
            <TextInput id={`${id}-meant`} value={meant} onChange={(e) => setMeant(e.target.value)} placeholder="the right words" maxLength={240} />
          </label>
          <div className={styles.fixActions}>
            <Button type="submit" size="sm" variant="primary" disabled={busy || !heard.trim() || !meant.trim()}>Save</Button>
            <Button type="button" size="sm" variant="quiet" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      )}
      {note && <p className={styles.fixNote} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
    </div>
  );
}
