/**
 * RemoteFilesTab — a team computer's session files (Dec 20 2026, plan Part E), read and changed through that
 * computer's Peer Control as far as its owner's grant says (`files`: read or write); that computer checks every call.
 *
 *   app / src / index.ts                       each part opens that folder
 *   ┌────────────────────────────────────────┐
 *   │ ▸ components                           │  a folder: its entries (secrets are never listed there)
 *   │   index.ts                     1.2 KB  │
 *   └────────────────────────────────────────┘
 *   a text file: its text; with write, an editor and Save
 */
import { useCallback, useEffect, useState } from 'react';
import Button from '@/components/ui/Button';
import TextArea from '@/components/ui/TextArea';
import { ComputerActError, loadComputerFiles, saveComputerFile, type ComputerFileView } from '@/lib/computersApi';
import styles from '@/styles/modules/RemoteSessionPanel.module.css';

function sizeLabel(size: number | null): string {
  if (size === null) return '';
  if (size < 1024) return `${size} B`;
  return size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
}

const message = (err: unknown): string => (err instanceof ComputerActError ? err.message : 'That didn’t work. Try again.');

export default function RemoteFilesTab({ computerId, sessionId }: { computerId: string; sessionId: string }) {
  const [path, setPath] = useState('');
  const [view, setView] = useState<{ key: string; value: ComputerFileView } | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [draft, setDraft] = useState<{ key: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const key = `${computerId}:${sessionId}:${path}`;

  useEffect(() => {
    let live = true;
    loadComputerFiles(computerId, sessionId, path)
      .then((value) => { if (live) setView({ key, value }); })
      .catch((err: unknown) => { if (live) setError({ key, text: message(err) }); });
    return () => { live = false; };
  }, [computerId, sessionId, path, key]);

  const open = useCallback((next: string) => {
    setPath(next);
    setSaved(null);
  }, []);

  const shown = view?.key === key ? view.value : null;
  const failed = error?.key === key ? error.text : null;
  const parts = path ? path.split('/') : [];
  const text = shown?.kind === 'file' ? (draft?.key === key ? draft.text : shown.text) : '';
  const changed = shown?.kind === 'file' && draft?.key === key && draft.text !== shown.text;

  const save = async () => {
    if (!shown || shown.kind !== 'file' || saving) return;
    setSaving(true);
    try {
      await saveComputerFile(computerId, sessionId, path, text);
      setView({ key, value: { ...shown, text, size: new Blob([text]).size } });
      setDraft(null);
      setSaved('Saved');
    } catch (err) {
      setSaved(message(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.files}>
      <nav className={styles.crumbs} aria-label="Folder path">
        <button type="button" className={styles.crumb} onClick={() => open('')} aria-current={path === '' ? 'true' : undefined}>
          Project
        </button>
        {parts.map((part, i) => {
          const to = parts.slice(0, i + 1).join('/');
          return (
            <span key={to} className={styles.crumbPart}>
              <span aria-hidden="true">/</span>
              <button type="button" className={styles.crumb} onClick={() => open(to)} aria-current={to === path ? 'true' : undefined}>
                {part}
              </button>
            </span>
          );
        })}
      </nav>
      {failed && <p className={styles.tabNote} role="alert">{failed}</p>}
      {!failed && !shown && <p className={styles.tabNote} role="status">Reading…</p>}
      {shown?.kind === 'folder' && (
        <>
          {shown.entries.length === 0 && <p className={styles.tabNote}>Nothing here.</p>}
          <ul className={styles.fileList}>
            {shown.entries.map((e) => {
              const to = path ? `${path}/${e.name}` : e.name;
              return (
                <li key={e.name}>
                  <button type="button" className={styles.fileRow} onClick={() => open(to)}>
                    <span className={styles.fileName}>{e.kind === 'folder' ? `▸ ${e.name}` : e.name}</span>
                    <span className={styles.fileSize}>{sizeLabel(e.size)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {shown.truncated && <p className={styles.tabNote}>Only the first entries are listed.</p>}
        </>
      )}
      {shown?.kind === 'file' && (
        shown.canWrite ? (
          <form className={styles.fileEdit} onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <TextArea
              className={styles.fileText}
              value={text}
              onChange={(e) => { setDraft({ key, text: e.currentTarget.value }); setSaved(null); }}
              rows={16}
              spellCheck={false}
              aria-label={`Edit ${path}`}
            />
            <span className={styles.fileActions}>
              {saved && <span className={styles.fileSaved} role="status">{saved}</span>}
              <Button size="sm" variant="primary" type="submit" disabled={!changed || saving}>{saving ? 'Saving…' : 'Save'}</Button>
            </span>
          </form>
        ) : (
          <pre className={styles.fileText} aria-label={path}>{shown.text}</pre>
        )
      )}
    </div>
  );
}
