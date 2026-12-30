/**
 * @module stepExplain
 * ✦ Explain in the AGENTS tab (Dec 3 2026): what one step, or one subagent, is doing or did, in plain words.
 *
 *   ✦ click ─▶ stepExplainStore.ask ─▶ POST /api/sessions/:id/explain ─▶ server/stepExplain.ts (claude -p, haiku, no tools)
 *                                   ◀─ { text } ─▶ saved as an AI POPUPS entry (mode 'explain-step')
 *
 * The request names the step or subagent; the server builds the text the model sees from its own record.
 * This file holds the request shape, the key an answer is kept under and the label AI POPUPS shows.
 */
import type { RowExplainTarget } from './agentFlow';

export type ExplainDepth = 'simple' | 'detailed';
export const EXPLAIN_DEPTHS: readonly ExplainDepth[] = ['simple', 'detailed'];
export const EXPLAIN_DEPTH_LABEL: Record<ExplainDepth, string> = { simple: 'Simple', detailed: 'Detailed' };

/**
 * What is explained. A subagent also carries `version` (its status and tool count): a subagent that has moved
 * on since its last explanation is asked about again, and one that finished keeps its answer.
 */
export type ExplainTarget =
  | Extract<RowExplainTarget, { kind: 'step' }>
  | (Extract<RowExplainTarget, { kind: 'subagent' }> & { version: string });

/** One explanation the person asked for: the target, and the words around it for the popup and AI POPUPS. */
export interface ExplainSubject {
  sessionId: string;
  target: ExplainTarget;
  /** e.g. "Bash · fork · 19:42:35" or "Explore subagent". */
  title: string;
  /** The command, input or task being explained. */
  text: string;
  projectName: string;
  sessionTitle: string;
}

/** Where an answer is kept: in the store, and as a saved entry's `prompt`. */
export function explainKey(sessionId: string, target: ExplainTarget, depth: ExplainDepth): string {
  return target.kind === 'step'
    ? `explain-step|${sessionId}|step|${target.at}|${target.tool}|${target.nth}|${depth}`
    : `explain-step|${sessionId}|subagent|${target.agentId}|${target.version}|${depth}`;
}

/** The POST body: the client-only `version` stays here. */
export function explainBody(target: ExplainTarget, depth: ExplainDepth): Record<string, unknown> {
  return target.kind === 'step'
    ? { kind: 'step', at: target.at, tool: target.tool, nth: target.nth, depth }
    : { kind: 'subagent', agentId: target.agentId, depth };
}

/** AI POPUPS' Source for a saved explanation: its label and depth, then what was explained. */
export function explainSelection(subject: Pick<ExplainSubject, 'title' | 'text'>, depth: ExplainDepth): string {
  const head = `${subject.title} · ${EXPLAIN_DEPTH_LABEL[depth]}`;
  return subject.text.trim() ? `${head}\n${subject.text}` : head;
}

/** Ask the server. Throws an Error whose message is fit to show. */
export async function fetchExplanation(sessionId: string, target: ExplainTarget, depth: ExplainDepth): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(explainBody(target, depth)),
    });
  } catch {
    throw new Error('Couldn’t reach the server. Try again.');
  }
  const json = (await res.json().catch(() => null)) as { data?: { text?: unknown }; error?: unknown } | null;
  if (res.ok && typeof json?.data?.text === 'string') return json.data.text;
  if (typeof json?.error === 'string' && json.error) throw new Error(json.error);
  // An older server has no such route.
  if (res.status === 404) throw new Error('This server can’t explain steps yet: update it to the latest version.');
  throw new Error('The explainer failed. Try again.');
}
