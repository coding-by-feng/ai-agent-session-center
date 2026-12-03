/**
 * Translation log persistence helpers.
 *
 * Backs the REVIEW tab. Records are created when the user clicks any of the
 * four select-to-translate buttons (spawn time) and updated with the captured
 * AI response when the corresponding floating session is closed.
 */
import { db, type DbTranslationLog } from './db';
import { cleanCapturedOutput } from './ansi';

const RESPONSE_CAP_BYTES = 256 * 1024; // safety cap so IndexedDB stays small

function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback — sufficient for client-only ids
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export type NewTranslationLog = Omit<
  DbTranslationLog,
  'id' | 'uuid' | 'response' | 'notes' | 'archived' | 'favorite' | 'alias' | 'sourceFilePath' | 'createdAt' | 'updatedAt'
> & { uuid?: string; sourceFilePath?: string };

/** Create a draft log with no captured response. Returns the assigned uuid. */
export async function createLog(input: NewTranslationLog): Promise<string> {
  const now = Date.now();
  const id = input.uuid ?? uuid();
  await db.translationLogs.add({
    ...input,
    uuid: id,
    response: '',
    notes: '',
    archived: 0,
    favorite: 0,
    alias: '',
    sourceFilePath: input.sourceFilePath ?? '',
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

/** Find by uuid (the stable id we use across spawn-time and close-time). */
export async function findByUuid(uuidValue: string): Promise<DbTranslationLog | undefined> {
  return db.translationLogs.where('uuid').equals(uuidValue).first();
}

/** Find by the floating terminal id (used when the float is closed). */
export async function findByFloatTerminalId(terminalId: string): Promise<DbTranslationLog | undefined> {
  return db.translationLogs.where('floatTerminalId').equals(terminalId).first();
}

/** Patch fields on an existing log. */
export async function updateLog(uuidValue: string, patch: Partial<DbTranslationLog>): Promise<void> {
  const row = await findByUuid(uuidValue);
  if (!row || row.id === undefined) return;
  await db.translationLogs.update(row.id, { ...patch, updatedAt: Date.now() });
}

/**
 * Capture a response from raw terminal output. Strips ANSI, trims whitespace,
 * caps the size, and persists to the matching log entry (looked up by
 * floatTerminalId).
 */
export async function captureResponse(floatTerminalId: string, rawOutput: string): Promise<void> {
  const row = await findByFloatTerminalId(floatTerminalId);
  if (!row || row.id === undefined) return;
  const cleaned = cleanCapturedOutput(rawOutput).trim();
  const capped = cleaned.length > RESPONSE_CAP_BYTES
    ? cleaned.slice(cleaned.length - RESPONSE_CAP_BYTES)
    : cleaned;
  await db.translationLogs.update(row.id, {
    response: capped,
    updatedAt: Date.now(),
  });
}

/**
 * Re-point AI-popup/REVIEW log rows from an old origin session id to a new one.
 * Called when a session is re-keyed (clone/fork/`claude --resume` via
 * replacesId). Without this, every popup spawned before the re-key keeps
 * pointing at the dead origin id, so AiPopupHistory — which lists by
 * originSessionId — shows EMPTY for the resumed session after a restart.
 */
export async function migrateOriginSessionId(oldId: string, newId: string): Promise<void> {
  if (!oldId || oldId === newId) return;
  const rows = await db.translationLogs.where('originSessionId').equals(oldId).toArray();
  if (rows.length === 0) return;
  await db.transaction('rw', db.translationLogs, async () => {
    for (const row of rows) {
      if (row.id !== undefined) {
        await db.translationLogs.update(row.id, { originSessionId: newId, updatedAt: Date.now() });
      }
    }
  });
}

export interface ListFilters {
  mode?: DbTranslationLog['mode'] | 'all';
  archived?: 'all' | 'active' | 'archived';
  favorite?: boolean;
  originSessionId?: string;
  search?: string;
}

/** List logs matching filters, newest first. */
export async function listLogs(filters: ListFilters = {}): Promise<DbTranslationLog[]> {
  let collection = db.translationLogs.orderBy('createdAt').reverse();
  if (filters.mode && filters.mode !== 'all') {
    collection = collection.filter((row) => row.mode === filters.mode);
  }
  if (filters.archived === 'active') {
    collection = collection.filter((row) => row.archived === 0);
  } else if (filters.archived === 'archived') {
    collection = collection.filter((row) => row.archived === 1);
  }
  if (filters.favorite) {
    collection = collection.filter((row) => row.favorite === 1);
  }
  if (filters.originSessionId) {
    collection = collection.filter((row) => row.originSessionId === filters.originSessionId);
  }
  const rows = await collection.toArray();
  if (filters.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    return rows.filter((row) =>
      row.selection.toLowerCase().includes(q) ||
      row.response.toLowerCase().includes(q) ||
      row.contextLine.toLowerCase().includes(q) ||
      row.notes.toLowerCase().includes(q) ||
      row.filePath.toLowerCase().includes(q),
    );
  }
  return rows;
}

/** Thin wrapper: active (non-archived) logs spawned from a given session. */
export async function listByOriginSession(sessionId: string): Promise<DbTranslationLog[]> {
  return listLogs({ originSessionId: sessionId, archived: 'active' });
}

export async function setArchived(uuidValue: string, archived: boolean): Promise<void> {
  await updateLog(uuidValue, { archived: archived ? 1 : 0 });
}

export async function setNotes(uuidValue: string, notes: string): Promise<void> {
  await updateLog(uuidValue, { notes });
}

export async function setFavorite(uuidValue: string, favorite: boolean): Promise<void> {
  await updateLog(uuidValue, { favorite: favorite ? 1 : 0 });
}

export async function setAlias(uuidValue: string, alias: string): Promise<void> {
  await updateLog(uuidValue, { alias });
}

/** Favorited logs whose selection came from a given markdown file — used to
 *  highlight those selections back in the file viewer. */
export async function listFavoritedByFile(sourceFilePath: string): Promise<DbTranslationLog[]> {
  if (!sourceFilePath) return [];
  return db.translationLogs
    .where('sourceFilePath').equals(sourceFilePath)
    .filter((row) => row.favorite === 1)
    .toArray();
}

export async function deleteLog(uuidValue: string): Promise<void> {
  const row = await findByUuid(uuidValue);
  if (!row || row.id === undefined) return;
  await db.translationLogs.delete(row.id);
}

// ---------------------------------------------------------------------------
// ✦ Explain in the AGENTS tab (Dec 3 2026)
// ---------------------------------------------------------------------------
// An explanation is saved as mode 'explain-step', complete in one write: no floating session to wait for.
// `prompt` holds the step's explain key (lib/stepExplain `explainKey`), so the same step at the same depth
// is shown from here instead of being asked, and paid for, again.

/** The newest saved explanation with this key in this session, if any. */
export async function findExplanation(originSessionId: string, key: string): Promise<DbTranslationLog | undefined> {
  const rows = await db.translationLogs
    .where('originSessionId')
    .equals(originSessionId)
    .filter((row) => row.mode === 'explain-step' && row.prompt === key)
    .toArray();
  return rows.reduce<DbTranslationLog | undefined>((newest, row) => (!newest || row.createdAt > newest.createdAt ? row : newest), undefined);
}

export interface NewExplanation {
  key: string;
  /** What was explained, headed by its label: REVIEW's Source. */
  selection: string;
  response: string;
  originSessionId: string;
  originProjectName: string;
  originSessionTitle: string;
}

/** Save an explanation; returns its uuid (REVIEW's `?uuid=` link). */
export async function saveExplanation(input: NewExplanation): Promise<string> {
  const now = Date.now();
  const id = uuid();
  await db.translationLogs.add({
    uuid: id,
    mode: 'explain-step',
    nativeLanguage: '',
    learningLanguage: '',
    selection: input.selection,
    contextLine: '',
    filePath: '',
    fileContent: '',
    prompt: input.key,
    response: input.response.slice(0, RESPONSE_CAP_BYTES),
    originSessionId: input.originSessionId,
    originProjectName: input.originProjectName,
    originSessionTitle: input.originSessionTitle,
    floatTerminalId: '',
    notes: '',
    archived: 0,
    favorite: 0,
    alias: '',
    sourceFilePath: '',
    createdAt: now,
    updatedAt: now,
  });
  return id;
}
