/**
 * FileSelectionBar — what to do with the files chosen in the tree (Dec 16 2026, VPS file management P2).
 *
 *   3 chosen · src/a.ts …   [⤓ Download] [Move…] [Copy…] [Rename] [Trash]  ✕
 *   Move to folder: [ docs/          ] [Move] [Cancel]          ← the field opens in place of the actions
 *
 * Shown above the tree while a ⌘/Ctrl or Shift click has chosen rows (FileTree `onSelectionChange`). Download is one
 * .zip of the selection. Move and copy go into a folder typed as a project path and never replace anything (a clash
 * keeps both, "name (2)"). Rename is for one item. Trash moves them into AASC's trash, from where the Trash panel
 * restores them. An item inside a chosen folder goes with that folder, not twice (`topLevel`). Each batch ends with one
 * toast naming what failed, if anything did.
 */
import { useEffect, useRef, useState } from 'react';
import Button from '@/components/ui/Button';
import { showToast } from '@/components/ui/ToastContainer';
import {
  copyFiles, intoFolder, moveFiles, nameOf, parentOf, selectionArchiveUrl, summarize, topLevel, trashFiles, type OpResult,
} from '@/lib/fileOpsApi';
import styles from '@/styles/modules/FileOps.module.css';

interface Props {
  root: string;
  paths: string[];
  /** Ends the choice (✕, or after a move, rename or trash). */
  onClear: () => void;
  /** After anything on disk changed: the tree reloads. */
  onChanged: () => void;
}

type Field = { kind: 'move' | 'copy' | 'rename'; value: string } | null;

export default function FileSelectionBar({ root, paths, onClear, onChanged }: Props) {
  const [field, setField] = useState<Field>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const chosen = topLevel(paths);

  const fieldKind = field?.kind;
  useEffect(() => { if (fieldKind) inputRef.current?.select(); }, [fieldKind]);

  if (chosen.length === 0) return null;
  const single = chosen.length === 1;

  const finish = (verb: string, results: OpResult[], clear: boolean) => {
    const { text, failed } = summarize(verb, results);
    showToast(text, failed > 0 ? 'error' : 'success', failed > 0 ? 8000 : 3000);
    onChanged();
    if (clear && failed === 0) onClear();
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error', 8000);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (!field) return;
    const value = field.value.trim();
    if (field.kind === 'rename') {
      if (!value || value.includes('/')) { showToast('A name, without a /', 'error'); return; }
      const from = chosen[0];
      const to = `${parentOf(from) === '/' ? '' : parentOf(from)}/${value}`;
      setField(null);
      void run(async () => finish('Renamed', await moveFiles(root, [{ from, to }]), true));
      return;
    }
    const items = intoFolder(chosen, value);
    const kind = field.kind;
    setField(null);
    void run(async () => {
      if (kind === 'move') finish('Moved', await moveFiles(root, items), true);
      else finish('Copied', await copyFiles(root, items), false);
    });
  };

  const trash = () => void run(async () => finish('Moved to the trash:', await trashFiles(root, chosen), true));

  const download = () => {
    const a = document.createElement('a');
    a.href = selectionArchiveUrl(root, chosen);
    a.rel = 'noopener';
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const label = single ? nameOf(chosen[0]) : `${chosen.length} chosen`;

  return (
    <div className={styles.bar} role="toolbar" aria-label="Chosen files" aria-busy={busy || undefined}>
      <span className={styles.count} title={chosen.join('\n')}>{label}</span>
      <button type="button" className={styles.clear} onClick={onClear} aria-label="Stop choosing files" title="Stop choosing files">✕</button>
      {field ? (
        <form className={styles.field} onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <label className={styles.fieldLabel}>
            {field.kind === 'rename' ? 'New name' : field.kind === 'move' ? 'Move to folder' : 'Copy to folder'}
            <input
              ref={inputRef}
              className={styles.input}
              value={field.value}
              onChange={(e) => setField({ ...field, value: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setField(null); } }}
              placeholder={field.kind === 'rename' ? 'name' : '/ for the top of the project'}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <Button type="submit" size="sm" variant="primary" disabled={busy}>
            {field.kind === 'rename' ? 'Rename' : field.kind === 'move' ? 'Move' : 'Copy'}
          </Button>
          <Button size="sm" variant="quiet" onClick={() => setField(null)}>Cancel</Button>
        </form>
      ) : (
        <span className={styles.actions}>
          <Button size="sm" onClick={download} disabled={busy}>Download</Button>
          <Button size="sm" onClick={() => setField({ kind: 'move', value: parentOf(chosen[0]) })} disabled={busy}>Move…</Button>
          <Button size="sm" onClick={() => setField({ kind: 'copy', value: parentOf(chosen[0]) })} disabled={busy}>Copy…</Button>
          {single && <Button size="sm" onClick={() => setField({ kind: 'rename', value: nameOf(chosen[0]) })} disabled={busy}>Rename</Button>}
          <Button size="sm" variant="danger" className={styles.trash} onClick={trash} disabled={busy}>Trash</Button>
        </span>
      )}
    </div>
  );
}
