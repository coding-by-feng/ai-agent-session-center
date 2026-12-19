/**
 * Agenda task attachments (Dec 19 2026): images, videos and any other file added to a task.
 *
 * Modelled on note media (noteMedia.ts): bytes on disk under `<data>/agenda-media/`, one metadata row per file
 * in SQLite (`agenda_media`), base64 data-URL uploads. Unlike note media:
 * - any file type is taken. Only the image/video allow-list is served inline; everything else goes out as a
 *   download (`application/octet-stream`, `Content-Disposition: attachment`) with a sandbox CSP, so an uploaded
 *   HTML or SVG file can never run as this origin.
 * - a file belongs to a task id. The add-task box uploads against the id the task is about to get, so a file can
 *   briefly belong to no task; the sweep removes files whose task is gone, once they are older than an hour.
 * - the URL ends in the file's extension (`/api/agenda-media/<id>.png`): the Markdown renderer tells video from
 *   image by it.
 *
 * Files never leave this Mac: Agenda Cloud Sync carries the description text only, so another computer sees
 * the link but not the file.
 */
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type Database from 'better-sqlite3';

export const MAX_AGENDA_MEDIA_BYTES = 25 * 1024 * 1024;
export const MAX_AGENDA_MEDIA_PER_TASK = 20;
export const AGENDA_MEDIA_ORPHAN_TTL_MS = 60 * 60 * 1000;
/** All attachments together, and those whose task does not exist yet (a draft's, or random ids). */
export const MAX_AGENDA_MEDIA_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_AGENDA_MEDIA_PENDING_BYTES = 200 * 1024 * 1024;
/** The longest base64 body a 25 MB file needs, so a bigger one is refused before it is decoded. */
export const MAX_AGENDA_MEDIA_DATA_URL_CHARS = Math.ceil((MAX_AGENDA_MEDIA_BYTES * 4) / 3) + 512;

/** Shown inline. SVG is not here on purpose: it can carry script. */
const INLINE_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv',
};

const ID_RE = /^[a-f0-9]{32}$/;
/** The served name: `<id>` plus an optional extension. */
const FILE_RE = /^([a-f0-9]{32})(\.[a-z0-9]{1,8})?$/;
/** Agenda ids: uuids since Dec 2026, shorter ids from older AASC versions. */
const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATA_URL_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(?:;[a-z0-9=._+-]+)*;base64,(.*)$/is;

export interface AgendaMediaItem {
  id: string;
  taskId: string;
  name: string;
  mime: string;
  bytes: number;
  /** Shown inline (an allow-listed image or video) rather than as a download. */
  inline: boolean;
  url: string;
  createdAt: number;
}

interface Row {
  id: string;
  task_id: string;
  name: string;
  mime: string;
  ext: string;
  bytes: number;
  created_at: number;
}

export type AgendaMediaError = 'invalid-data-url' | 'too-large' | 'too-many' | 'full' | 'bad-task' | 'write-failed';

export const AGENDA_MEDIA_ERRORS: Record<AgendaMediaError, string> = {
  'invalid-data-url': 'The file could not be read.',
  'too-large': 'Files are limited to 25 MB.',
  'too-many': `A task holds at most ${MAX_AGENDA_MEDIA_PER_TASK} files.`,
  full: 'There is no room for more attachments on this computer. Remove some first.',
  'bad-task': 'That is not a task id.',
  'write-failed': 'The file could not be saved on this computer.',
};

/** A file name made safe to show and to offer as a download name: no folders, no control characters. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f"]/g, '').trim().slice(0, 200);
  return clean || 'file';
}

/** The extension a stored file gets: the allow-listed one for inline types, else the name's own (letters/digits). */
function extensionFor(mime: string, name: string): string {
  const inline = INLINE_MIME[mime];
  if (inline) return inline;
  const m = /\.([a-z0-9]{1,8})$/i.exec(name);
  return m ? m[1].toLowerCase() : 'bin';
}

export function agendaMediaUrl(id: string, ext: string): string {
  return `/api/agenda-media/${id}.${ext}`;
}

export interface AgendaMediaStore {
  save(taskId: string, name: string, dataUrl: string): { ok: true; item: AgendaMediaItem } | { ok: false; error: AgendaMediaError };
  list(): AgendaMediaItem[];
  resolve(file: string): { path: string; mime: string; name: string; inline: boolean } | null;
  remove(id: string): boolean;
  /** Files whose task no longer exists, past the TTL. Returns how many went. */
  sweep(taskExists: (taskId: string) => boolean): number;
}

export function createAgendaMediaStore(opts: {
  db: Database.Database;
  dir: string;
  now?: () => number;
  /** Whether a task exists; files for one that doesn't yet count toward the smaller pending cap. */
  taskExists?: (taskId: string) => boolean;
}): AgendaMediaStore {
  const { db, dir } = opts;
  const taskExists = opts.taskExists ?? (() => true);
  const now = opts.now ?? Date.now;
  db.exec(`CREATE TABLE IF NOT EXISTS agenda_media (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    ext TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_agenda_media_task ON agenda_media(task_id)');

  const pathOf = (row: Pick<Row, 'id' | 'ext'>) => join(dir, `${row.id}.${row.ext}`);
  const view = (row: Row): AgendaMediaItem => ({
    id: row.id, taskId: row.task_id, name: row.name, mime: row.mime, bytes: row.bytes,
    inline: Boolean(INLINE_MIME[row.mime]), url: agendaMediaUrl(row.id, row.ext), createdAt: row.created_at,
  });
  const getRow = (id: string) => db.prepare('SELECT * FROM agenda_media WHERE id = ?').get(id) as Row | undefined;
  const dropRow = (row: Row) => {
    try { rmSync(pathOf(row), { force: true }); } catch { /* already gone */ }
    db.prepare('DELETE FROM agenda_media WHERE id = ?').run(row.id);
  };

  return {
    save(taskId, name, dataUrl) {
      if (!TASK_ID_RE.test(taskId)) return { ok: false, error: 'bad-task' };
      if (dataUrl.length > MAX_AGENDA_MEDIA_DATA_URL_CHARS) return { ok: false, error: 'too-large' };
      const m = DATA_URL_RE.exec(dataUrl);
      if (!m) return { ok: false, error: 'invalid-data-url' };
      if (Math.floor((m[2].length * 3) / 4) > MAX_AGENDA_MEDIA_BYTES + 2) return { ok: false, error: 'too-large' };
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length === 0) return { ok: false, error: 'invalid-data-url' };
      if (buf.length > MAX_AGENDA_MEDIA_BYTES) return { ok: false, error: 'too-large' };
      const count = (db.prepare('SELECT COUNT(*) AS n FROM agenda_media WHERE task_id = ?').get(taskId) as { n: number }).n;
      if (count >= MAX_AGENDA_MEDIA_PER_TASK) return { ok: false, error: 'too-many' };
      const total = (db.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM agenda_media').get() as { n: number }).n;
      if (total + buf.length > MAX_AGENDA_MEDIA_TOTAL_BYTES) return { ok: false, error: 'full' };
      if (!taskExists(taskId)) {
        const pending = (db.prepare('SELECT task_id, bytes FROM agenda_media').all() as Array<{ task_id: string; bytes: number }>)
          .filter((r) => !taskExists(r.task_id))
          .reduce((sum, r) => sum + r.bytes, 0);
        if (pending + buf.length > MAX_AGENDA_MEDIA_PENDING_BYTES) return { ok: false, error: 'full' };
      }
      const clean = cleanFileName(name);
      const mime = (m[1] ?? '').toLowerCase() || 'application/octet-stream';
      const row: Row = { id: randomBytes(16).toString('hex'), task_id: taskId, name: clean, mime, ext: extensionFor(mime, clean), bytes: buf.length, created_at: now() };
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(pathOf(row), buf, { mode: 0o600 });
      } catch {
        return { ok: false, error: 'write-failed' };
      }
      try {
        db.prepare('INSERT INTO agenda_media (id, task_id, name, mime, ext, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(row.id, row.task_id, row.name, row.mime, row.ext, row.bytes, row.created_at);
      } catch {
        // The sweep walks rows only: a file with no row would stay for good.
        try { rmSync(pathOf(row), { force: true }); } catch { /* nothing to remove */ }
        return { ok: false, error: 'write-failed' };
      }
      return { ok: true, item: view(row) };
    },
    list() {
      return (db.prepare('SELECT * FROM agenda_media ORDER BY created_at, id').all() as Row[]).map(view);
    },
    resolve(file) {
      const m = FILE_RE.exec(file);
      if (!m) return null;
      const row = getRow(m[1]);
      // Only its own extension (or none): `<id>.html` never serves a stored PNG.
      if (!row || (m[2] !== undefined && m[2] !== `.${row.ext}`) || !existsSync(pathOf(row))) return null;
      return { path: pathOf(row), mime: row.mime, name: row.name, inline: Boolean(INLINE_MIME[row.mime]) };
    },
    remove(id) {
      if (!ID_RE.test(id)) return false;
      const row = getRow(id);
      if (!row) return false;
      dropRow(row);
      return true;
    },
    sweep(taskExists) {
      const stale = db.prepare('SELECT * FROM agenda_media WHERE created_at < ?').all(now() - AGENDA_MEDIA_ORPHAN_TTL_MS) as Row[];
      let removed = 0;
      for (const row of stale) {
        if (taskExists(row.task_id)) continue;
        dropRow(row);
        removed++;
      }
      return removed;
    },
  };
}

const UploadSchema = z.object({ name: z.string().max(1000), dataUrl: z.string().min(1).max(MAX_AGENDA_MEDIA_DATA_URL_CHARS + 200) }).strict();

/** `filename*` per RFC 5987, so any name survives the header. */
function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const rfc5987 = encodeURIComponent(name).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${rfc5987}`;
}

/**
 * Routes, mounted inside the API router (so they sit behind the same sign-in as the agenda routes):
 * `GET /agenda-media` (every file's metadata), `POST /agenda/:taskId/media` `{ name, dataUrl }`,
 * `GET /agenda-media/:file`, `DELETE /agenda-media/:id`. `onChange` announces a change (agenda_update).
 */
export function createAgendaMediaRouter(getStore: () => AgendaMediaStore, onChange: () => void = () => {}): Router {
  const router = Router();
  router.get('/agenda-media', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, data: getStore().list() });
  });
  router.post('/agenda/:taskId/media', (req: Request, res: Response) => {
    const body = UploadSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ success: false, error: 'Send { name, dataUrl }.' });
      return;
    }
    const result = getStore().save(String(req.params.taskId), body.data.name, body.data.dataUrl);
    if (!result.ok) {
      res.status(result.error === 'write-failed' ? 500 : result.error === 'too-large' || result.error === 'full' ? 413 : 400)
        .json({ success: false, error: AGENDA_MEDIA_ERRORS[result.error] });
      return;
    }
    onChange();
    res.json({ ok: true, data: result.item });
  });
  router.get('/agenda-media/:file', (req: Request, res: Response) => {
    const media = getStore().resolve(String(req.params.file));
    if (!media) {
      res.status(404).json({ success: false, error: 'Not found' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Even an inline file never runs script or loads anything as this origin.
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'");
    if (media.inline) {
      res.type(media.mime);
      res.setHeader('Content-Disposition', contentDisposition('inline', media.name));
    } else {
      res.type('application/octet-stream');
      res.setHeader('Content-Disposition', contentDisposition('attachment', media.name));
    }
    res.sendFile(media.path, (err) => {
      if (err && !res.headersSent) res.status(500).end();
    });
  });
  router.delete('/agenda-media/:id', (req: Request, res: Response) => {
    if (!getStore().remove(String(req.params.id))) {
      res.status(404).json({ success: false, error: 'Not found' });
      return;
    }
    onChange();
    res.json({ ok: true });
  });
  return router;
}
