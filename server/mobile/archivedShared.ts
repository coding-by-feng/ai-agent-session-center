/**
 * @module archivedShared
 * HISTORY → Archived for a remote device (Dec 19 2026, plan D12): `GET /api/archived-shared`.
 *
 * The history list (`/api/db/sessions`) answers this Mac only. An archived card has left memory, so the live list's
 * sharing can't vouch for it; the archive step keeps `remote_visible` on its row (apiRouter `finishArchive`). This
 * route lists only rows archived while shared, newest first, with the fields Archived draws: never another session.
 * Resume goes through `POST /api/sessions/:id/resume`, whose gate admits the same rows (`isSharedArchivedRow`).
 *
 *   { success: true, data: [{ id, title, project_name, project_path, model, archived_at, archive_room, ... }] }
 */
import { Router } from 'express';
import type { DbSessionRow } from '../../src/types/api.js';

/** The row as Archived draws it; no summary, remark or labels. */
export type ArchivedSharedRow = Pick<DbSessionRow,
  'id' | 'title' | 'project_name' | 'project_path' | 'model' | 'source' | 'status' | 'started_at' | 'ended_at'
  | 'last_activity_at' | 'total_prompts' | 'total_tool_calls' | 'archived' | 'archived_at' | 'archive_room'>;

export function archivedSharedView(row: DbSessionRow): ArchivedSharedRow {
  return {
    id: row.id, title: row.title, project_name: row.project_name, project_path: row.project_path, model: row.model,
    source: row.source, status: row.status, started_at: row.started_at, ended_at: row.ended_at,
    last_activity_at: row.last_activity_at, total_prompts: row.total_prompts, total_tool_calls: row.total_tool_calls,
    archived: row.archived, archived_at: row.archived_at ?? null, archive_room: row.archive_room ?? null,
  };
}

export function createArchivedSharedRouter(listRows: () => DbSessionRow[]): Router {
  const router = Router();
  router.get('/archived-shared', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json({ success: true, data: listRows().filter((r) => r.archived_at != null && r.remote_visible === 1).map(archivedSharedView) });
    } catch {
      res.status(500).json({ success: false, error: 'Could not read the archived sessions' });
    }
  });
  return router;
}
