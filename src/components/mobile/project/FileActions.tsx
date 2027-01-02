/**
 * FileActions — what the phone can do with one file or folder (Dec 24 2026): edit, download, rename, move, move to
 * Trash. One sheet from a row's ⋯ and from an open file's ⋯. Changing anything needs Full control; reading and
 * downloading don't.
 */
import { plainError } from '@/lib/requestJson';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, ConfirmSheet, EmptyState, ListRow, ListSection, Sheet } from '../kit';
import { showToast } from '@/components/ui/ToastContainer';
import { baseName, joinRel, parentRel } from '@/lib/phoneProject';
import { listDir, type DirItem } from '@/lib/phoneFiles';
import { movePath, nameProblem, renamePath, trashPath } from '@/lib/phoneFileOps';
import { requireFullControl } from '@/stores/fullControlStore';
import styles from '@/styles/modules/mobile/FileOps.module.css';

export interface FileTarget {
  path: string;
  isDir: boolean;
}

export interface FileActionsProps {
  projectPath: string;
  /** What the sheet is about; null: closed. */
  target: FileTarget | null;
  onClose: () => void;
  onDownload: (path: string, name: string) => void;
  /** Absent: this file can't be edited as text (or it is a folder, or a row's sheet). */
  onEdit?: () => void;
  /** It has another place now (`to`), or is in the Trash (null). */
  onMoved: (target: FileTarget, to: string | null) => void;
}

type Step = 'menu' | 'rename' | 'move' | 'trash';
const FIT = ['fit'] as const;
const LARGE = ['large'] as const;
const messageOf = (err: unknown): string => plainError(err instanceof Error ? err.message : String(err));

/** One line of text and its button: a new name, a new folder's or file's name. */
export function NameForm({ label, initial = '', submit, busy, error, onSubmit }: {
  label: string; initial?: string; submit: string; busy: boolean; error: string | null; onSubmit: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  const [touched, setTouched] = useState(false);
  const problem = nameProblem(name);
  const send = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!problem && !busy) onSubmit(name.trim());
  };
  const shown = error ?? (touched ? problem : null);
  return (
    <form className={styles.form} onSubmit={send}>
      <input
        className={styles.input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label={label}
        aria-invalid={shown !== null}
        placeholder={label}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        autoFocus
      />
      {shown && <p className={styles.error} role="alert">{shown}</p>}
      <Button variant="primary" type="submit" block loading={busy}>{submit}</Button>
    </form>
  );
}

/** Pick a folder of the project: walk in, or move here. */
function FolderPicker({ projectPath, target, busy, error, onPick }: {
  projectPath: string; target: FileTarget; busy: boolean; error: string | null; onPick: (folder: string) => void;
}) {
  const [folder, setFolder] = useState(parentRel(target.path));
  const [loaded, setLoaded] = useState<{ folder: string; items: DirItem[] | null } | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    listDir(projectPath, folder, ac.signal).then(
      (r) => setLoaded({ folder, items: r.ok ? (r.data.items ?? []).filter((i) => i.type === 'dir') : null }),
      () => { /* aborted */ },
    );
    return () => ac.abort();
  }, [projectPath, folder]);
  const items = loaded?.folder === folder ? loaded.items : undefined;
  const here = folder === parentRel(target.path);
  // A folder can't go inside itself.
  const folders = (items ?? []).map((i) => joinRel(folder, i.name)).filter((p) => p !== target.path);
  return (
    <>
      <ListSection header={folder === '/' ? 'Project folder' : folder.slice(1)}>
        {folder !== '/' && <ListRow title="Up one folder" onClick={() => setFolder(parentRel(folder))} />}
        {folders.map((p) => <ListRow key={p} title={baseName(p)} chevron onClick={() => setFolder(p)} />)}
        {items !== undefined && folders.length === 0 && folder === '/' && <ListRow title="No folders here" />}
      </ListSection>
      {items === undefined && <EmptyState live title="Loading…" />}
      {items === null && <p className={styles.error} role="alert">This folder can’t be read.</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.foot}>
        <Button variant="primary" block loading={busy} disabledReason={here ? 'It is in this folder now' : undefined} onClick={() => onPick(folder)}>Move here</Button>
      </div>
    </>
  );
}

function Body({ projectPath, target, onClose, onDownload, onEdit, onMoved }: FileActionsProps & { target: FileTarget }) {
  const [step, setStep] = useState<Step>('menu');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = baseName(target.path);

  const ask = (next: Step, purpose: string) => () => void requireFullControl(purpose).then((open) => { if (open) setStep(next); });
  const run = async (action: () => Promise<string | null>, purpose: string, done: (to: string | null) => string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // The ten minutes may have ended while the name was typed.
      if (!(await requireFullControl(purpose))) return;
      const to = await action();
      showToast(done(to), 'success');
      onMoved(target, to);
      onClose();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };
  const download = () => {
    onClose();
    onDownload(target.path, target.isDir ? `${name}.zip` : name);
  };

  return (
    <>
      <Sheet open={step === 'menu'} onClose={onClose} title={name} detents={FIT} testId="file-actions">
        <ListSection label={`What to do with ${name}`}>
          {onEdit && <ListRow title="Edit" onClick={() => void requireFullControl('Edit this file').then((open) => { if (open) { onClose(); onEdit(); } })} />}
          <ListRow title={target.isDir ? 'Download as .zip' : 'Download'} onClick={download} />
          <ListRow title="Rename…" onClick={ask('rename', 'Rename')} />
          <ListRow title="Move…" onClick={ask('move', 'Move')} />
          <ListRow title="Move to Trash…" destructive onClick={ask('trash', 'Move to Trash')} />
        </ListSection>
      </Sheet>
      <Sheet open={step === 'rename'} onClose={onClose} title={`Rename ${name}`} detents={FIT}>
        <NameForm
          label="New name" initial={name} submit="Rename" busy={busy} error={error}
          onSubmit={(next) => (next === name ? onClose() : void run(() => renamePath(projectPath, target.path, next), 'Rename', () => `Renamed to ${next}`))}
        />
      </Sheet>
      <Sheet open={step === 'move'} onClose={onClose} title={`Move ${name}`} detents={LARGE}>
        <FolderPicker
          projectPath={projectPath} target={target} busy={busy} error={error}
          onPick={(folder) => void run(() => movePath(projectPath, target.path, folder), 'Move', (to) => `Moved to ${to?.slice(1) ?? folder}`)}
        />
      </Sheet>
      <ConfirmSheet
        open={step === 'trash'}
        title={`Move ${name} to Trash?`}
        message={error ? <span role="alert">{error}</span> : 'You can restore it from Trash in this project’s folder menu.'}
        confirmLabel="Move to Trash"
        danger
        busy={busy}
        onConfirm={() => void run(async () => { await trashPath(projectPath, target.path); return null; }, 'Move to Trash', () => `Moved ${name} to Trash`)}
        onCancel={onClose}
      />
    </>
  );
}

export default function FileActions(props: FileActionsProps) {
  const { target } = props;
  return target ? <Body key={target.path} {...props} target={target} /> : null;
}
