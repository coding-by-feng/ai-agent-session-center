/**
 * HISTORY → Archived on a remote device (Dec 19 2026, plan D12): the sessions archived while shared with it, by the
 * room each was archived from, from the Mac's `GET /api/archived-shared`. Resume brings one back into its room;
 * "Resume all" resumes a room's sessions one at a time and stops at the first that fails (a full terminal budget).
 *
 *   MOBILE › PHONE · 2                  [ Resume all ]
 *     Release notes   archived 2h ago   [ Resume ]
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { authFetch } from '@/hooks/useAuth';
import { requestSessionResume } from '@/lib/sessionActions';
import { groupArchivedByRoom, refileResumed, type ArchiveGroup } from '@/lib/sessionArchive';
import { useRoomStore } from '@/stores/roomStore';
import { showToast } from '@/components/ui/ToastContainer';
import Button from '@/components/ui/Button';
import { ConfirmSheet } from '@/components/ui/BottomSheet';
import { readJson } from '@/lib/requestJson';
import { requireFullControl } from '@/stores/fullControlStore';
import EmptyState from '@/components/ui/EmptyState';
import type { DbSessionRow } from '@/types';
import styles from '@/styles/modules/PhoneViews.module.css';

const QUERY_KEY = ['archived-shared'];

async function readArchived(): Promise<DbSessionRow[]> {
  const res = await authFetch('/api/archived-shared');
  if (!res.ok) throw new Error(res.status === 404 ? 'Your Mac needs an update to list archived sessions here.' : 'Could not load archived sessions');
  const body = (await res.json()) as { data?: DbSessionRow[] };
  return body.data ?? [];
}

function ago(at: number | null | undefined, now: number): string {
  if (!at) return '';
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  if (min < 60) return `archived ${min < 1 ? 'just now' : `${min} min ago`}`;
  const h = Math.floor(min / 60);
  return h < 24 ? `archived ${h} h ago` : `archived ${Math.floor(h / 24)} d ago`;
}

export default function PhoneArchivedShared({ search }: { search: string }) {
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch, dataUpdatedAt } = useQuery({ queryKey: QUERY_KEY, queryFn: readArchived });
  const rooms = useRoomStore((s) => s.rooms);
  const liveRoomIds = useMemo(() => new Set(rooms.map((r) => r.id)), [rooms]);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DbSessionRow | null>(null);
  const resuming = useRef(new Set<string>());

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data ?? []).filter((r) => !q || [r.title, r.project_name].some((t) => t?.toLowerCase().includes(q)));
  }, [data, search]);
  const groups = useMemo(() => groupArchivedByRoom(rows, liveRoomIds), [rows, liveRoomIds]);

  const resumeOne = useCallback(async (id: string): Promise<boolean> => {
    if (resuming.current.has(id)) return true;
    resuming.current.add(id);
    try {
      const result = await requestSessionResume(id, undefined, authFetch);
      showToast(result.message, result.ok ? 'success' : 'error');
      if (result.ok && result.terminalId && result.archiveRoom) {
        const outcome = await refileResumed(result.terminalId, result.archiveRoom);
        if (outcome === 'refused') showToast('Resumed, but couldn’t put it back in its room', 'error');
      }
      return result.ok;
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Resume failed', 'error');
      return false;
    } finally {
      resuming.current.delete(id);
    }
  }, []);

  const resumeAll = async (group: ArchiveGroup) => {
    setBusy(`room:${group.key}`);
    let done = 0;
    for (const row of group.rows) {
      if (!(await resumeOne(row.id))) break;
      done += 1;
    }
    if (done < group.rows.length) showToast(`Resumed ${done} of ${group.rows.length} from ${group.label}`, 'error');
    setBusy(null);
    void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  };

  const resume = async (id: string) => {
    setBusy(id);
    if (await resumeOne(id)) void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    setBusy(null);
  };

  /** Delete needs Full control (Dec 24 2026): unlocked first, then asked. */
  const askDelete = async (row: DbSessionRow) => { if (await requireFullControl('Delete a session')) setDeleting(row); };
  const cancelDelete = useCallback(() => setDeleting(null), []);
  const remove = async (row: DbSessionRow) => {
    setBusy(row.id);
    try {
      await readJson<unknown>(await authFetch(`/api/db/sessions/${encodeURIComponent(row.id)}`, { method: 'DELETE' }), 'Could not delete the session');
      showToast('Deleted from history', 'success');
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
    setBusy(null);
    setDeleting(null);
  };

  if (isLoading) return <EmptyState busy fill title="Loading archived sessions…" />;
  if (isError) return <EmptyState fill tone="error" title="Could not load archived sessions" hint={error?.message} action={<Button onClick={() => refetch()}>Retry</Button>} />;
  if (groups.length === 0) {
    return search.trim()
      ? <EmptyState fill title="No archived sessions match" />
      : <EmptyState fill title="Nothing archived" hint="Sessions archived on your Mac while shared with this phone show here." />;
  }
  return (
    <>
      {groups.map((group) => (
        <section key={group.key || 'none'} aria-label={`${group.label}, ${group.rows.length} archived`}>
          <div className={styles.groupHeadingRow}>
            <h2 className={styles.groupHeading}>{`${group.label}${group.gone ? ' (deleted)' : ''} · ${group.rows.length}`}</h2>
            {group.rows.length > 1 && (
              <Button size="sm" disabled={busy !== null} onClick={() => void resumeAll(group)} aria-label={`Resume all ${group.rows.length} from ${group.label}`}>
                {busy === `room:${group.key}` ? 'Resuming…' : 'Resume all'}
              </Button>
            )}
          </div>
          <ul className={styles.list} role="list">
            {group.rows.map((row) => (
              <li key={row.id} className={styles.row}>
                <span className={styles.archivedText}>
                  <span className={styles.rowTitle}>{row.title || row.project_name || 'Untitled session'}</span>
                  <span className={styles.rowMeta}>{[row.project_name !== row.title ? row.project_name : '', ago(row.archived_at, dataUpdatedAt)].filter(Boolean).join(' · ')}</span>
                </span>
                <Button size="sm" disabled={busy !== null} onClick={() => void resume(row.id)} aria-label={`Resume ${row.title || row.project_name}`}>
                  {busy === row.id ? 'Resuming…' : 'Resume'}
                </Button>
                <Button size="sm" variant="quiet" disabled={busy !== null} onClick={() => void askDelete(row)} aria-label={`Delete ${row.title || row.project_name}`}>Delete</Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <ConfirmSheet
        open={deleting !== null}
        title="Delete this session from history?"
        message={`"${deleting?.title || deleting?.project_name || 'Untitled session'}" and everything recorded for it are removed. This cannot be undone.`}
        confirmLabel="Delete"
        danger
        busy={deleting !== null && busy === deleting.id}
        onConfirm={() => { if (deleting) void remove(deleting); }}
        onCancel={cancelDelete}
      />
    </>
  );
}
