/**
 * The phone's project actions (plan 16, P2, Dec 7 2026): Check, Pull, Push and Clone on the Mac,
 * through `/api/phone-resources/projects/:id/*`, and reading back a job it started. Each carries the
 * `binding` name the projects read returned. A refusal comes back in the Mac's own words (the
 * desktop's: "Clone this project first.", "The cloud connection changed…"), thrown as
 * `PhoneActionError` so a screen can show it as it is.
 */
import { z } from 'zod';
import type { PhoneProjectAction, PhoneProjectActionResult } from '@/types/phoneResources';
import { PhoneProjectSchema } from './phoneResourcesApi';

export const ACTION_UNREACHABLE = 'Couldn’t reach your Mac. Check the connection and try again.';
export const ACTION_UNSUPPORTED = 'Your Mac’s AASC can’t do this from a phone yet. Update AASC on your Mac.';

export class PhoneActionError extends Error {
  constructor(message: string, readonly code: string | null = null, readonly status: number | null = null) {
    super(message);
  }
}

const JobSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['get-project', 'pull-project', 'push-project']),
  state: z.enum(['queued', 'running', 'complete', 'partial', 'failed', 'cancelled', 'interrupted']),
  steps: z.array(z.object({
    label: z.string().max(1024),
    state: z.enum(['pending', 'running', 'complete', 'failed', 'skipped']),
    error: z.string().max(4096).optional(),
  })).max(20),
});

const ResultSchema = z.object({ job: JobSchema.nullable(), project: PhoneProjectSchema.nullable() });

const RefusalSchema = z.object({ error: z.string().max(4096), code: z.string().max(64).optional() });

async function send(path: string, init: RequestInit): Promise<PhoneProjectActionResult> {
  let res: Response;
  try {
    res = await fetch(path, { cache: 'no-store', ...init });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new PhoneActionError(ACTION_UNREACHABLE);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const refusal = RefusalSchema.safeParse(body);
    // A 404 without a code: an older Mac (no such route), or a job this phone didn't start.
    if (res.status === 404 && !(refusal.success && refusal.data.code)) throw new PhoneActionError(ACTION_UNSUPPORTED, null, 404);
    throw new PhoneActionError(refusal.success ? refusal.data.error : ACTION_UNREACHABLE, refusal.success ? refusal.data.code ?? null : null, res.status);
  }
  const parsed = ResultSchema.safeParse(body);
  if (!parsed.success) throw new PhoneActionError(ACTION_UNREACHABLE);
  return parsed.data as PhoneProjectActionResult;
}

const projectPath = (id: string, action: string) => `/api/phone-resources/projects/${encodeURIComponent(id)}/${action}`;

const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function runProjectAction(id: string, action: PhoneProjectAction, binding: string): Promise<PhoneProjectActionResult> {
  return send(projectPath(id, action), postJson({ binding }));
}

export function cloneProject(id: string, input: { parentPath: string; directoryName: string }, binding: string): Promise<PhoneProjectActionResult> {
  return send(projectPath(id, 'clone'), postJson({ binding, ...input }));
}

export function readProjectJob(jobId: string, binding: string, signal?: AbortSignal): Promise<PhoneProjectActionResult> {
  const query = new URLSearchParams({ binding });
  return send(`/api/phone-resources/jobs/${encodeURIComponent(jobId)}?${query}`, { signal });
}

/** A job that won't change any more. */
export function jobEnded(state: string): boolean {
  return ['complete', 'partial', 'failed', 'cancelled', 'interrupted'].includes(state);
}
