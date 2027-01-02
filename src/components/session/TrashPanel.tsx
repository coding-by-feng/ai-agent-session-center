/**
 * TrashPanel — a project's trash (Dec 16 2026, VPS file management P2): what was trashed from the Files tab, newest
 * first, each with Restore (back where it was; "name (2)" when that name is taken now). Empty removes everything for
 * good after a second press; entries also go by themselves after 30 days (server/fileOps.ts).
 */
import { plainError } from '@/lib/requestJson';
import { useCallback, useEffect, useState } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { showToast } from '@/components/ui/ToastContainer';
import { emptyTrash, formatBytes, listTrash, restoreTrash, summarize, TRASH_MODAL_ID, type TrashItem } from '@/lib/fileOpsApi';
import styles from '@/styles/modules/FileOps.module.css';

interface Props {
  root: string;
  /** After a restore: the tree reloads. */
  onChanged: () => void;
}

export default function TrashPanel({ root, onChanged }: Props) {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await listTrash(root));
      setError(null);
    } catch (err) {
      setError(plainError(err instanceof Error ? err.message : String(err)));
    }
  }, [root]);
  useEffect(() => { void load(); }, [load]);

  const restore = async (ids: string[]) => {
    setBusy(true);
    try {
      const { text, failed } = summarize('Restored', await restoreTrash(root, ids));
      showToast(text, failed > 0 ? 'error' : 'success', failed > 0 ? 8000 : 3000);
      onChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error', 8000);
    } finally {
      setBusy(false);
      await load();
    }
  };

  const empty = async () => {
    if (!confirmEmpty) { setConfirmEmpty(true); return; }
    setBusy(true);
    try {
      const removed = await emptyTrash(root);
      showToast(`Removed ${removed} for good`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error', 8000);
    } finally {
      setBusy(false);
      setConfirmEmpty(false);
      await load();
    }
  };

  const total = (items ?? []).reduce((n, i) => n + i.size, 0);

  return (
    <Modal modalId={TRASH_MODAL_ID} title="Trash">
      <div className={styles.trashPanel}>
        {error ? (
          <p className={styles.trashNote} role="alert">{error}</p>
        ) : items === null ? (
          <p className={styles.trashNote}>Loading…</p>
        ) : items.length === 0 ? (
          <p className={styles.trashNote}>Nothing in this project’s trash.</p>
        ) : (
          <ul className={styles.trashList} aria-label="Trashed files">
            {items.map((item) => (
              <li key={item.id} className={styles.trashRow}>
                <span className={styles.trashPath} title={item.path}>{item.path}{item.isDir ? '/' : ''}</span>
                <span className={styles.trashMeta}>{formatBytes(item.size)} · {new Date(item.at).toLocaleString()}</span>
                <Button size="sm" onClick={() => void restore([item.id])} disabled={busy} aria-label={`Restore ${item.path}`}>Restore</Button>
              </li>
            ))}
          </ul>
        )}
        {items && items.length > 0 && (
          <div className={styles.trashFooter}>
            <span className={styles.trashMeta}>{items.length} item{items.length === 1 ? '' : 's'} · {formatBytes(total)} · kept 30 days</span>
            <span className={styles.actions}>
              <Button size="sm" onClick={() => void restore(items.map((i) => i.id))} disabled={busy}>Restore all</Button>
              <Button size="sm" variant="danger" onClick={() => void empty()} disabled={busy}>
                {confirmEmpty ? 'Remove for good?' : 'Empty trash'}
              </Button>
            </span>
          </div>
        )}
      </div>
    </Modal>
  );
}
