/**
 * voiceCentrals.ts — which Global session answers "Call AASC" (Dec 19 2026, plan D15), through the Mac:
 *
 *   GET /api/voice/centrals            { centrals: [{ centralId, title, running }], chosen }
 *   PUT /api/voice/brain { centralId } choose one (a remote device: only a central shared with it)
 */
import { z } from 'zod';
import { authFetch } from '@/hooks/useAuth';

const ChoicesSchema = z.object({
  centrals: z.array(z.object({ centralId: z.string().max(128), title: z.string().max(512), running: z.boolean() })).max(100),
  chosen: z.string().max(128).nullable(),
});
export type VoiceCentralChoices = z.infer<typeof ChoicesSchema>;

/** Null from a Mac too old to say, or on any failure: the picker just doesn't show. */
export async function fetchVoiceCentrals(): Promise<VoiceCentralChoices | null> {
  try {
    const res = await authFetch('/api/voice/centrals');
    if (!res.ok) return null;
    const parsed = ChoicesSchema.safeParse(((await res.json()) as { data?: unknown }).data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** How long Call AASC waits to hear which Globals run before it just calls. */
export const CHOICES_WAIT_MS = 4_000;

/** The choices when a call must ask which Global answers it: two or more running. Null: call at once. */
export async function runningCentralChoices(waitMs = CHOICES_WAIT_MS): Promise<VoiceCentralChoices | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  const choices = await Promise.race([fetchVoiceCentrals(), late]);
  clearTimeout(timer);
  return choices && choices.centrals.filter((c) => c.running).length > 1 ? choices : null;
}

export async function chooseVoiceCentral(centralId: string): Promise<void> {
  const res = await authFetch('/api/voice/brain', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ centralId }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? 'Couldn’t save the choice');
  }
}
