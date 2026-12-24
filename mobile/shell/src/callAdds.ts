// callAdds.ts — ＋ Add on the call page (Nov 24 2026; its own file since Dec 24 2026): files, a skill or command and
// call-memory answers for the call on screen. Each upload keeps to the call it was added to, also when another call
// comes on screen meanwhile.
import {
  addSkillToCall, CALL_FILE_MAX_BYTES, decideMemory, fileToBase64, removeFromCall, requestCommands, requestMemory, saveCorrection, uploadToCall, type AddResult,
} from './callAdd.js';
import type { HttpRequester } from './http.js';
import { openCallAddSheet, type CallAddSheet } from './ui/callAddSheet.js';
import type { CallScreen, PhoneCall } from './openCalls.js';
import type { CallLine } from './voiceCall.js';

export interface CallAddsDeps {
  requester(): HttpRequester;
  /** The call on screen, when it is up. */
  current(): PhoneCall | null;
  /** Is this call still up (on screen or not)? */
  isUp(call: PhoneCall): boolean;
  patch(call: PhoneCall, patch: Partial<CallScreen>): void;
  openSheet?: typeof openCallAddSheet;
  readFile?(file: Blob): Promise<string>;
}

export interface CallAdds {
  open(fixText?: string): void;
  fixLine(text: string): void;
  remove(id: string): void;
  /** The sheet is about the call on screen: closed when that changes. */
  closeSheet(): void;
}

export function createCallAdds(deps: CallAddsDeps): CallAdds {
  let sheet: CallAddSheet | null = null;
  /** Picked files go to the Mac one at a time (each crosses the native bridge whole). */
  let uploads: Promise<void> = Promise.resolve();
  /** The ✎ that opened the sheet on Fix misheard words, for focus when it closes. */
  let fixing: string | null = null;

  const target = (call: PhoneCall | null): { call: PhoneCall; line: CallLine; callId: string } | null =>
    (call?.line && call.callId !== null ? { call, line: call.line, callId: call.callId } : null);

  /** Shows what the Mac now holds, or why it didn't take it. */
  function settle(call: PhoneCall, result: AddResult): void {
    if (!deps.isUp(call)) return;
    if (!result.ok) {
      deps.patch(call, { addNotice: result.message });
      return;
    }
    call.edits += 1;
    const { pending } = call.view;
    deps.patch(call, { pending: pending.some((p) => p.id === result.item.id) ? pending : [...pending, result.item], addNotice: null });
  }

  async function send(on: { call: PhoneCall; line: CallLine; callId: string }, file: File): Promise<AddResult> {
    // Checked before reading: a 1 GB video read as base64 would take the WebView, and the call, down.
    if (!deps.isUp(on.call)) return { ok: false, message: 'The call ended before it was sent.' };
    if (file.size > CALL_FILE_MAX_BYTES) return { ok: false, message: `${file.name} is over 100 MB.` };
    try {
      const base64 = await (deps.readFile ?? fileToBase64)(file);
      return await uploadToCall(deps.requester(), on.line, on.callId, { name: file.name, type: file.type, base64, size: file.size });
    } catch {
      return { ok: false, message: `Couldn’t read ${file.name}.` };
    }
  }

  function addFiles(call: PhoneCall, files: readonly File[]): void {
    const on = target(call);
    if (!on || files.length === 0 || !deps.isUp(call)) return;
    deps.patch(call, { adding: call.view.adding + files.length, addNotice: null });
    for (const file of files) {
      uploads = uploads.then(async () => {
        settle(call, await send(on, file));
        if (deps.isUp(call)) deps.patch(call, { adding: Math.max(0, call.view.adding - 1) });
      });
    }
  }

  function open(fixText?: string): void {
    const on = target(deps.current());
    if (!on || sheet) return;
    const { call, line, callId } = on;
    const http = deps.requester();
    sheet = (deps.openSheet ?? openCallAddSheet)({
      addFiles: (files) => addFiles(call, files),
      loadCommands: () => requestCommands(http, line, call.cli),
      pickCommand: (token) => {
        deps.patch(call, { addNotice: null });
        void addSkillToCall(http, line, callId, token).then((result) => settle(call, result));
      },
      loadMemory: () => requestMemory(http, line),
      decideMemory: (id, action) => decideMemory(http, line, id, action),
      saveCorrection: (heard, meant) => saveCorrection(http, line, heard, meant),
      onClosed: () => {
        sheet = null;
        globalThis.document?.getElementById(fixing ?? 'call-add')?.focus();
        fixing = null;
      },
    }, fixText ? { fix: fixText } : undefined);
  }

  return {
    open,
    fixLine(text) {
      fixing = (globalThis.document?.activeElement as HTMLElement | null)?.id || null;
      open(text);
    },
    remove(id) {
      const on = target(deps.current());
      if (!on) return;
      on.call.edits += 1;
      deps.patch(on.call, { pending: on.call.view.pending.filter((p) => p.id !== id) });
      // A refusal (already taken by a question) needs nothing more: the next progress read shows the Mac's list.
      void removeFromCall(deps.requester(), on.line, on.callId, id);
    },
    closeSheet() {
      sheet?.close();
      sheet = null;
    },
  };
}
