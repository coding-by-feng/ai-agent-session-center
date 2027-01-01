// callRowActions.ts — the "Not sent yet" rows of the call on screen (Jan 2 2027, saidRows.ts): edit, move, delete, and
// Queue all / Send now. Each change shows at once and is asked of the Mac; a refusal says why, and the next progress
// read puts the rows right.
import type { HttpRequester } from './http.js';
import type { CallScreen, PhoneCall } from './openCalls.js';
import { heldRows, inOrder, movedIds, requestEditRow, requestRemoveRow, requestRowOrder, requestSendRows, type RowResult, type RowsTo, type SaidRow } from './saidRows.js';
import type { CallLine } from './voiceCall.js';
import { openRowSheet, type RowSheet } from './ui/rowSheet.js';

export interface CallRowDeps {
  requester(): HttpRequester;
  /** The call on screen, when it is up. */
  current(): PhoneCall | null;
  isUp(call: PhoneCall): boolean;
  patch(call: PhoneCall, patch: Partial<CallScreen>): void;
  /** Read the call's progress now: what was sent leaves the screen without waiting for the next read. */
  reread(call: PhoneCall): void;
  openSheet?: typeof openRowSheet;
}

export interface CallRowActions {
  edit(id: string): void;
  move(id: string, by: -1 | 1): void;
  remove(id: string): void;
  send(to: RowsTo): void;
  /** The sheet is about a row of the call on screen: closed when that changes. */
  closeSheet(): void;
}

export function createCallRowActions(deps: CallRowDeps): CallRowActions {
  let sheet: RowSheet | null = null;

  async function change(next: (rows: readonly SaidRow[]) => SaidRow[], ask: (http: HttpRequester, line: CallLine, callId: string) => Promise<RowResult>, sending: RowsTo | null = null): Promise<void> {
    const call = deps.current();
    if (!call?.line || call.callId === null) return;
    call.rowEdits += 1;
    deps.patch(call, { rows: next(call.view.rows ?? []), rowsNotice: null, ...(sending ? { rowsSending: sending } : {}) });
    const result = await ask(deps.requester(), call.line, call.callId);
    call.rowEdits += 1;
    if (!deps.isUp(call)) return;
    deps.patch(call, { ...(sending ? { rowsSending: null } : {}), ...(result.ok ? {} : { rowsNotice: result.message }) });
    if (sending) deps.reread(call);
  }

  const rowsNow = (): SaidRow[] => heldRows(deps.current()?.view.rows ?? []);

  return {
    edit(id) {
      const row = rowsNow().find((r) => r.id === id);
      if (!row || sheet) return;
      sheet = (deps.openSheet ?? openRowSheet)(row.text, {
        save: (text) => {
          if (text !== row.text) void change((rows) => rows.map((r) => (r.id === id ? { ...r, text } : r)), (http, line, callId) => requestEditRow(http, line, callId, id, text));
        },
        onClosed: () => {
          sheet = null;
          globalThis.document?.getElementById(`call-row-edit-${id}`)?.focus();
        },
      });
    },
    move(id, by) {
      const ids = rowsNow().map((r) => r.id);
      const next = movedIds(ids, id, by);
      if (next !== ids) void change((rows) => inOrder(rows, next), (http, line, callId) => requestRowOrder(http, line, callId, next));
    },
    remove(id) {
      void change((rows) => rows.filter((r) => r.id !== id), (http, line, callId) => requestRemoveRow(http, line, callId, id));
    },
    send(to) {
      if (rowsNow().length === 0 || deps.current()?.view.rowsSending) return;
      void change((rows) => [...rows], (http, line, callId) => requestSendRows(http, line, callId, to), to);
    },
    closeSheet() { sheet?.close(); },
  };
}
