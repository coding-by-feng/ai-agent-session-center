/**
 * FolderMenu — ＋ in the Project tab's header, for the folder on screen (Dec 24 2026): a new folder or file, files
 * from the phone, the folder as a .zip, and the project's Trash. Changes need Full control.
 */
import { plainError } from '@/lib/requestJson';
import { useEffect, useRef, useState } from 'react';
import { Button, EmptyState, ListRow, ListSection, Sheet } from '../kit';
import { showToast } from '@/components/ui/ToastContainer';
import { baseName } from '@/lib/phoneProject';
import { formatBytes, listTrash, restoreTrash, type TrashItem } from '@/lib/fileOpsApi';
import { inFolder, makeFile, makeFolder } from '@/lib/phoneFileOps';
import { requireFullControl } from '@/stores/fullControlStore';
import { NameForm } from './FileActions';
import styles from '@/styles/modules/mobile/FileOps.module.css';

export interface FolderMenuProps {
  projectPath: string;
  folder: string;
  open: boolean;
  onClose: () => void;
  onDownload: (path: string, name: string) => void;
  onUpload: (files: File[]) => void;
  /** Something was made or restored: the list is out of date. `file`: a new file, to open. */
  onChanged: (file?: string) => void;
}

const FIT = ['fit'] as const;
const LARGE = ['large'] as const;
const messageOf = (err: unknown): string => plainError(err instanceof Error ? err.message : String(err));
type Step = 'menu' | 'folder' | 'file' | 'trash';

function Trash({ projectPath, onRestored }: { projectPath: string; onRestored: () => void }) {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let gone = false;
    listTrash(projectPath).then((list) => { if (!gone) { setItems(list); setError(null); } }, (err: unknown) => { if (!gone) setError(messageOf(err)); });
    return () => { gone = true; };
  }, [projectPath, attempt]);

  const restore = async (item: TrashItem) => {
    if (busy) return;
    setBusy(item.id);
    try {
      if (!(await requireFullControl('Restore from Trash'))) return;
      const [result] = await restoreTrash(projectPath, [item.id]);
      if (!result?.ok) throw new Error(result?.error || 'It could not be restored');
      showToast(`Restored ${baseName(result.to ?? item.path)}`, 'success');
      setItems((list) => list?.filter((i) => i.id !== item.id) ?? null);
      onRestored();
    } catch (err) {
      showToast(messageOf(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  if (error) return <EmptyState title="Couldn’t open the Trash" message={error} action={<Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>} />;
  if (!items) return <EmptyState live title="Loading…" />;
  if (items.length === 0) return <EmptyState title="The Trash is empty" />;
  return (
    <ListSection label="In the Trash">
      {items.map((item) => (
        <ListRow
          key={item.id}
          title={baseName(item.path)}
          subtitle={`${item.path.slice(1)} · ${item.isDir ? 'Folder' : formatBytes(item.size)}`}
          trailing={<Button small loading={busy === item.id} aria-label={`Restore ${baseName(item.path)}`} onClick={() => void restore(item)}>Restore</Button>}
        />
      ))}
    </ListSection>
  );
}

export default function FolderMenu({ projectPath, folder, open, onClose, onDownload, onUpload, onChanged }: FolderMenuProps) {
  const [step, setStep] = useState<Step>('menu');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const name = folder === '/' ? baseName(projectPath) : baseName(folder);

  const close = () => { setStep('menu'); setError(null); onClose(); };
  const ask = (next: Step, purpose: string) => () => void requireFullControl(purpose).then((ok) => { if (ok) setStep(next); });
  const make = async (kind: 'folder' | 'file', title: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await requireFullControl(kind === 'folder' ? 'New folder' : 'New file'))) return;
      const path = inFolder(folder, title);
      await (kind === 'folder' ? makeFolder : makeFile)(projectPath, path);
      close();
      onChanged(kind === 'file' ? path : undefined);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Sheet open={open && step === 'menu'} onClose={close} title={name || 'Project folder'} detents={FIT} testId="folder-menu">
        <ListSection label="Add here">
          <ListRow title="New folder…" onClick={ask('folder', 'New folder')} />
          <ListRow title="New file…" onClick={ask('file', 'New file')} />
          <ListRow title="Upload files…" onClick={() => picker.current?.click()} />
        </ListSection>
        <ListSection label="This folder">
          <ListRow title="Download as .zip" onClick={() => { close(); onDownload(folder, `${name || 'project'}.zip`); }} />
          <ListRow title="Trash" chevron onClick={ask('trash', 'Open the Trash')} />
        </ListSection>
        <input
          ref={picker}
          type="file"
          multiple
          className={styles.picker}
          aria-label="Files to upload"
          tabIndex={-1}
          onChange={(e) => {
            const files = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = '';
            if (files.length === 0) return;
            close();
            onUpload(files);
          }}
        />
      </Sheet>
      <Sheet open={open && step === 'folder'} onClose={close} title="New folder" detents={FIT}>
        <NameForm label="Folder name" submit="Create" busy={busy} error={error} onSubmit={(n) => void make('folder', n)} />
      </Sheet>
      <Sheet open={open && step === 'file'} onClose={close} title="New file" detents={FIT}>
        <NameForm label="File name" submit="Create" busy={busy} error={error} onSubmit={(n) => void make('file', n)} />
      </Sheet>
      <Sheet open={open && step === 'trash'} onClose={close} title="Trash" detents={LARGE}>
        <Trash projectPath={projectPath} onRestored={() => onChanged()} />
      </Sheet>
    </>
  );
}
