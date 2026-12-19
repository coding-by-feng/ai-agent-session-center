/**
 * @module notSecret
 * The person's "not a secret" answers for Save to cloud (Dec 18 2026). A cloud save refuses a file
 * whose text `redactText` changes; a false alarm (a Markdown table rule, a JSON example) used to block
 * that resource for good. Now each flagged line can be marked "not a secret" in the review.
 *
 * An answer covers one exact line of one file: its id is an HMAC of the file's real path and the raw
 * line under a key only this Mac holds, so
 *   - the id the review shows says nothing about the line (the value never leaves the server), and
 *   - a changed line, or the same text in another file, is a new id and is flagged again.
 * The server accepts only ids it has shown in a refusal (`issued`), so a caller can't mint approvals.
 * Answers live in `<cloud dir>/not-secret.json` (0600) and count for every save and Sync now.
 */
import { createHmac, randomBytes } from 'crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { z } from 'zod';

/** Kept answers; the oldest go first past this. */
export const NOT_SECRET_MAX = 5000;
/** Ids shown in refusals since start, accepted by `approveNotSecret`. */
const ISSUED_MAX = 20_000;
export const NOT_SECRET_ID_RE = /^[a-f0-9]{32}$/;

const FileSchema = z.object({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  ids: z.array(z.string().regex(NOT_SECRET_ID_RE)).max(NOT_SECRET_MAX),
});

interface State {
  key: Buffer;
  ids: Set<string>;
  file: string | null;
}

let state: State = { key: randomBytes(32), ids: new Set(), file: null };
const issued = new Set<string>();

/** Loads (or starts) the kept answers at `file`; null keeps them in memory only (tests, no cloud). */
export function configureNotSecret(file: string | null): void {
  issued.clear();
  if (!file) {
    state = { key: randomBytes(32), ids: new Set(), file: null };
    return;
  }
  try {
    const parsed = FileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    state = { key: Buffer.from(parsed.key, 'hex'), ids: new Set(parsed.ids), file };
  } catch {
    // Missing or unreadable: start empty with a fresh key (old answers can't match it anyway). Nothing is
    // written until the first answer: starting the router does no storage work.
    state = { key: randomBytes(32), ids: new Set(), file };
  }
}

function save(): void {
  if (!state.file) return;
  mkdirSync(dirname(state.file), { recursive: true });
  const tmp = `${state.file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ key: state.key.toString('hex'), ids: [...state.ids] }), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, state.file);
}

/** The id of one raw line of the file at `realPath`. */
export function secretLineId(realPath: string, line: string): string {
  return createHmac('sha256', state.key).update(`${realPath}\0${line}`).digest('hex').slice(0, 32);
}

/** Records that a refusal showed `id`, so the review may answer it. */
export function issueSecretLineId(id: string): void {
  if (issued.size >= ISSUED_MAX) issued.clear();
  issued.add(id);
}

export function isNotSecret(id: string): boolean {
  return state.ids.has(id);
}

/**
 * Keeps the person's answers. Every id must be one a refusal showed since start, else nothing is kept
 * and the ids it didn't know are returned (the line changed, or AASC restarted: review again).
 */
export function approveNotSecret(ids: readonly string[]): { ok: true } | { ok: false; unknown: string[] } {
  const unknown = ids.filter((id) => !issued.has(id));
  if (unknown.length > 0) return { ok: false, unknown };
  for (const id of ids) {
    state.ids.delete(id);
    state.ids.add(id);
  }
  while (state.ids.size > NOT_SECRET_MAX) state.ids.delete(state.ids.values().next().value as string);
  save();
  return { ok: true };
}
