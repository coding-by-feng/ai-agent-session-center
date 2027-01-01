// saidRows.ts — a call's "Not sent yet" rows (Jan 2 2027): what was said while the called session was busy, one row for
// each thing said, with the photos and files that came with it. The Mac holds them (server/voice/callRows.ts) and sends
// them with each progress read; the person edits, reorders or deletes them, then sends them all.
//
//   PUT|DELETE /api/voice/call/:id/rows/:rowId { text }   PUT …/rows { ids }   POST …/rows/send { to }
//
// Pure, with the requester passed in. The desktop's calls use it too (src/stores/voiceCallStore.ts).
import { parsePending, type AddedItem } from './callAdd.js';
import { bearer, field, jsonHeaders, type HttpRequester } from './http.js';
import type { CallLine } from './voiceCall.js';

export interface SaidRow {
  id: string;
  text: string;
  /** On its way to the session or its queue: not to be changed any more. */
  sending: boolean;
  files: AddedItem[];
}

/** Where Queue all and Send now send them: the session's Queue panel, or the session itself. */
export type RowsTo = 'queue' | 'session';

/** The Mac's limit for one row (callRows.ts ROW_TEXT_MAX). */
export const ROW_TEXT_MAX = 4_000;

export const ROW_FAILED_MESSAGE = 'That didn’t reach AASC. Try again.';
export const ROW_GONE_MESSAGE = 'That one is not waiting any more.';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The rows of a progress answer, keeping the well-formed ones; none from a Mac from before them. */
export function parseSaidRows(v: unknown): SaidRow[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((r) => (isObj(r) && typeof r.id === 'string' && r.id !== '' && typeof r.text === 'string'
    ? [{ id: r.id, text: r.text, sending: r.sending === true, files: parsePending(r.files) }] : []));
}

/** The rows the person can still change. */
export const heldRows = (rows: readonly SaidRow[]): SaidRow[] => rows.filter((r) => !r.sending);

/** The ids with `id` moved one place up (-1) or down (+1); the same ids at an end. */
export function movedIds(ids: readonly string[], id: string, by: -1 | 1): readonly string[] {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from === -1 || to < 0 || to >= ids.length) return ids;
  const rest = ids.filter((x) => x !== id);
  return [...rest.slice(0, to), id, ...rest.slice(to)];
}

/** The rows in the order of `ids`: those on their way stay first. */
export function inOrder(rows: readonly SaidRow[], ids: readonly string[]): SaidRow[] {
  const held = heldRows(rows);
  const named = ids.flatMap((id) => held.filter((r) => r.id === id));
  return [...rows.filter((r) => r.sending), ...named, ...held.filter((r) => !ids.includes(r.id))];
}

/** `message`: why not, in plain words. */
export type RowResult = { ok: true } | { ok: false; message: string };

const NO_ANSWER: RowResult = { ok: false, message: ROW_FAILED_MESSAGE };

async function change(http: HttpRequester, method: 'PUT' | 'DELETE', url: string, token: string, body?: unknown): Promise<RowResult> {
  try {
    const res = await http.request({
      method, url, timeoutMs: 8_000, ...(body === undefined ? { headers: bearer(token) } : { headers: jsonHeaders(token), body }),
    });
    if (res.status === 200) return { ok: true };
    return res.status === 404 ? { ok: false, message: ROW_GONE_MESSAGE } : NO_ANSWER;
  } catch {
    return NO_ANSWER;
  }
}

const rowsUrl = (line: CallLine, callId: string): string => `${line.origin}/api/voice/call/${encodeURIComponent(callId)}/rows`;

export const requestEditRow = (http: HttpRequester, line: CallLine, callId: string, id: string, text: string): Promise<RowResult> =>
  change(http, 'PUT', `${rowsUrl(line, callId)}/${encodeURIComponent(id)}`, line.token, { text });

export const requestRemoveRow = (http: HttpRequester, line: CallLine, callId: string, id: string): Promise<RowResult> =>
  change(http, 'DELETE', `${rowsUrl(line, callId)}/${encodeURIComponent(id)}`, line.token);

export const requestRowOrder = (http: HttpRequester, line: CallLine, callId: string, ids: readonly string[]): Promise<RowResult> =>
  change(http, 'PUT', rowsUrl(line, callId), line.token, { ids });

/** Queue all / Send now. The Mac says why when it can't (409); the call itself says the session's answer later. */
export async function requestSendRows(http: HttpRequester, line: CallLine, callId: string, to: RowsTo): Promise<RowResult> {
  try {
    const res = await http.request({
      method: 'POST', url: `${rowsUrl(line, callId)}/send`, headers: jsonHeaders(line.token), body: { to }, timeoutMs: 20_000,
    });
    if (res.status === 200) return { ok: true };
    const why = field(res.data, ['error']);
    return res.status === 409 && typeof why === 'string' && why !== '' ? { ok: false, message: why } : NO_ANSWER;
  } catch {
    return NO_ANSWER;
  }
}
