// callAdd.ts — the desktop's ＋ Add on a voice call (Dec 8 2026): a pasted screenshot, a dropped or picked file waits
// on this server for the person's next spoken question, which takes it to the session (server/voice/callAttach.ts).
// The phone's twin is mobile/shell/src/callAdd.ts; the routes, caps and item shape are the same.
//
// A page holds a real File, so it goes as the request body as is (no base64): application/octet-stream, because the
// server's JSON parser would read any other body first (voiceAttachRoute.test.ts pins the 415). The name rides
// X-File-Name percent-encoded (a header is Latin-1; the server decodes it), the type X-File-Type.
import { CALL_FILE_MAX_BYTES, parsePending, type AddedItem } from '../../../mobile/shell/src/callAdd';

export { CALL_FILE_MAX_BYTES };
export type { AddedItem };

/** What one question can carry (server/voice/callAttach.ts MAX_CALL_ATTACHMENTS). */
export const CALL_ADD_MAX = 10;

/** A large video over a home network: the phone allows the same. */
const UPLOAD_TIMEOUT_MS = 120_000;

export type CallAddResult = { ok: true; item: AddedItem } | { ok: false; message: string };

/** A browser names every pasted image "image.png": give it the time instead, so two screenshots read apart. */
export function pastedFileName(file: { name: string; type: string }, at: Date): string {
  const generic = file.name === '' || /^image\.(png|jpe?g|gif|webp|heic|heif|tiff?|bmp)$/i.test(file.name);
  if (!generic) return file.name;
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : (file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg');
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `screenshot-${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}.${ext}`;
}

/** "2 things go with your next question · 1 couldn’t be added", or '' with nothing added. */
export function addedSummary(chips: readonly { state: string }[]): string {
  const waiting = chips.filter((c) => c.state !== 'failed').length;
  const failed = chips.length - waiting;
  return [
    ...(waiting > 0 ? [`${waiting} ${waiting === 1 ? 'thing goes' : 'things go'} with your next question`] : []),
    ...(failed > 0 ? [`${failed} couldn’t be added`] : []),
  ].join(' · ');
}

/** ⌘V on a Mac, Ctrl+V elsewhere: the words the hint uses. */
export function pasteKeyLabel(platform: string = typeof navigator === 'undefined' ? '' : navigator.platform): string {
  return /mac|iphone|ipad/i.test(platform) ? '⌘V' : 'Ctrl+V';
}

function refusalOf(status: number, data: unknown, name: string): string {
  if (status === 413) return `${name} is over 100 MB.`;
  if (status === 409) return `Your next question already carries ${CALL_ADD_MAX} things.`;
  if (status === 404) return 'The call can no longer take it.';
  if (status === 415) return 'This AASC couldn’t take the file. Update it.';
  const said = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined;
  return typeof said === 'string' && said ? said.slice(0, 200) : `${name} couldn’t be added.`;
}

/** POST one file to the call, as raw bytes. */
export async function uploadFileToCall(
  callId: string,
  file: File,
  opts: { origin?: string; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<CallAddResult> {
  if (file.size > CALL_FILE_MAX_BYTES) return { ok: false, message: `${file.name} is over 100 MB.` };
  if (file.size === 0) return { ok: false, message: `${file.name} is empty.` };
  const doFetch = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const aborter = new AbortController();
  const timer = setTimeout(() => aborter.abort(), UPLOAD_TIMEOUT_MS);
  const onCancel = (): void => aborter.abort();
  opts.signal?.addEventListener('abort', onCancel, { once: true });
  if (opts.signal?.aborted) aborter.abort();
  try {
    const res = await doFetch(`${opts.origin ?? ''}/api/voice/call/${encodeURIComponent(callId)}/attach`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
        'X-File-Type': file.type || 'application/octet-stream',
      },
      body: file,
      credentials: 'same-origin',
      signal: aborter.signal,
    });
    const data: unknown = await res.json().catch(() => null);
    const item = res.status === 201 ? parsePending([(data as { data?: { item?: unknown } } | null)?.data?.item])[0] : undefined;
    return item ? { ok: true, item } : { ok: false, message: refusalOf(res.status, data, file.name) };
  } catch {
    // A timeout can still have landed on the server: the store's progress sync shows it if so.
    return { ok: false, message: opts.signal?.aborted ? 'Cancelled.' : 'Can’t reach AASC right now.' };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onCancel);
  }
}
