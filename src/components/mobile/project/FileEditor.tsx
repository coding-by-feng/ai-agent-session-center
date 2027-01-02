/**
 * FileEditor — a text file, edited on the phone (Dec 24 2026). What is typed is kept on the phone until it is saved
 * (phoneFileOps drafts), so leaving the tab or the app loses nothing. A file that changed on the Mac since is never
 * overwritten without asking.
 */
import { plainError } from '@/lib/requestJson';
import { useState } from 'react';
import { Button, ConfirmSheet } from '../kit';
import { showToast } from '@/components/ui/ToastContainer';
import { FileChangedError } from '@/lib/fileSystemProvider';
import { loadDraft, saveDraft, saveText } from '@/lib/phoneFileOps';
import { requireFullControl } from '@/stores/fullControlStore';
import styles from '@/styles/modules/mobile/FileOps.module.css';

export interface FileEditorProps {
  projectPath: string;
  path: string;
  name: string;
  content: string;
  mtimeMs?: number;
  /** Saved or given up: read the file again. */
  onDone: () => void;
}

export default function FileEditor({ projectPath, path, name, content: saved, mtimeMs, onDone }: FileEditorProps) {
  // A textarea turns Windows line ends into plain ones: edit without them, put them back on save.
  const windowsLines = saved.includes('\r\n');
  const content = windowsLines ? saved.replace(/\r\n/g, '\n') : saved;
  const [draft] = useState(() => loadDraft(projectPath, path));
  const base = draft ? draft.baseMtimeMs : mtimeMs;
  const [text, setText] = useState(draft?.text ?? content);
  const [saving, setSaving] = useState(false);
  const [ask, setAsk] = useState<'discard' | 'changed' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = text !== content;

  const change = (next: string) => {
    setText(next);
    const kept = saveDraft(projectPath, path, next === content ? null : { text: next, baseMtimeMs: base });
    setError(kept ? null : 'This edit is too big to keep on the phone. Save it before you leave.');
  };
  const leave = () => {
    saveDraft(projectPath, path, null);
    onDone();
  };
  const save = async (over: boolean) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      if (!(await requireFullControl('Save this file'))) return;
      await saveText(projectPath, path, windowsLines ? text.replace(/\n/g, '\r\n') : text, over ? undefined : base);
      showToast(`Saved ${name}`, 'success');
      leave();
    } catch (err) {
      if (err instanceof FileChangedError) setAsk('changed');
      else setError(plainError(err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.editor}>
      <div className={styles.editorBar} role="toolbar" aria-label={`Edit ${name}`}>
        <Button small onClick={() => (dirty ? setAsk('discard') : leave())}>Cancel</Button>
        <Button small variant="primary" loading={saving} onClick={() => (dirty ? void save(false) : leave())}>Save</Button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <textarea
        className={styles.text}
        value={text}
        onChange={(e) => change(e.target.value)}
        aria-label={`Contents of ${name}`}
        readOnly={saving}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        wrap="soft"
      />
      <ConfirmSheet
        open={ask === 'discard'} title="Discard your changes?" message={`What you typed in ${name} is lost.`} confirmLabel="Discard" danger
        onConfirm={leave} onCancel={() => setAsk(null)}
      />
      <ConfirmSheet
        open={ask === 'changed'} title={`${name} changed on the Mac`}
        message="Someone or an agent saved it after you started. Save over it, or go back and keep editing."
        confirmLabel="Save over it" danger busy={saving}
        onConfirm={() => { setAsk(null); void save(true); }} onCancel={() => setAsk(null)}
      />
    </div>
  );
}
