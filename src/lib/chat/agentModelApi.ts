/** agentModelApi — OpenCode's and Antigravity's models (server/agentModelRouter.ts). Never throws. */
import type { AgentModelsResponse } from '@/types/api';

export type AgentModelReply<T> = { ok: true; data: T } | { ok: false; error: string };

const UNREACHABLE = 'Couldn’t reach your Mac. Check the connection and try again.';

async function call<T>(url: string, init: RequestInit, fallback: string): Promise<AgentModelReply<T>> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => null)) as { data?: T; error?: unknown } | null;
    if (res.ok && body?.data !== undefined) return { ok: true, data: body.data };
    return { ok: false, error: typeof body?.error === 'string' ? body.error : fallback };
  } catch {
    return { ok: false, error: UNREACHABLE };
  }
}

const base = (sessionId: string): string => `/api/sessions/${encodeURIComponent(sessionId)}`;

export const fetchAgentModels = (sessionId: string, signal?: AbortSignal): Promise<AgentModelReply<AgentModelsResponse>> =>
  call(`${base(sessionId)}/agent-models`, { signal, cache: 'no-store' }, 'Your Mac couldn’t list this agent’s models.');

export const switchAgentModel = (sessionId: string, model: string, effort: string | null): Promise<AgentModelReply<unknown>> =>
  call(`${base(sessionId)}/agent-model`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, effort }),
  }, 'Couldn’t change the model.');
