/**
 * The saved calls of a session, for review (server/voice/callRecordsRouter.ts, Dec 15 2026). Never throws: a failed read
 * is an empty list or null, a failed write is false.
 */
import { z } from 'zod';

const CallSchema = z.object({
  id: z.string(),
  sessionId: z.string().nullable(),
  title: z.string(),
  device: z.enum(['mac', 'remote']),
  startedAt: z.number(),
  endedAt: z.number(),
  endReason: z.string(),
  reviewedAt: z.number().nullable(),
});
const LineSchema = z.object({ role: z.enum(['you', 'aasc', 'central']), text: z.string() });

export type SavedCall = z.infer<typeof CallSchema>;
export type SavedCallLine = z.infer<typeof LineSchema>;

const ListBody = z.object({ data: z.object({ calls: z.array(CallSchema) }) });
const OneBody = z.object({ data: z.object({ call: CallSchema.extend({ lines: z.array(LineSchema) }) }) });

/** `central`: the Voice central's own calls. */
export async function listSavedCalls(sessionId: string | 'central'): Promise<SavedCall[]> {
  try {
    const res = await fetch(`/api/voice/calls?sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' });
    if (!res.ok) return [];
    const parsed = ListBody.safeParse(await res.json());
    return parsed.success ? parsed.data.data.calls : [];
  } catch {
    return [];
  }
}

export async function readSavedCall(id: string): Promise<(SavedCall & { lines: SavedCallLine[] }) | null> {
  try {
    const res = await fetch(`/api/voice/calls/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const parsed = OneBody.safeParse(await res.json());
    return parsed.success ? parsed.data.data.call : null;
  } catch {
    return null;
  }
}

async function write(path: string, method: 'POST' | 'DELETE'): Promise<boolean> {
  try {
    return (await fetch(path, { method })).ok;
  } catch {
    return false;
  }
}

export const markCallReviewed = (id: string): Promise<boolean> => write(`/api/voice/calls/${encodeURIComponent(id)}/reviewed`, 'POST');
export const deleteSavedCall = (id: string): Promise<boolean> => write(`/api/voice/calls/${encodeURIComponent(id)}`, 'DELETE');

/** "Today 14:05 · 6 min · iPhone" — what a row says. */
export function savedCallSummary(call: SavedCall, now: number = Date.now()): string {
  const start = new Date(call.startedAt);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
  const day = sameDay(start, today) ? 'Today' : sameDay(start, yesterday) ? 'Yesterday' : start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const time = start.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const minutes = Math.max(1, Math.round((call.endedAt - call.startedAt) / 60_000));
  const device = call.device === 'remote' ? 'phone' : 'this Mac';
  return `${day} ${time} · ${minutes} min · ${device}`;
}
