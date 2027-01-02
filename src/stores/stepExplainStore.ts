/**
 * stepExplainStore — the answers ✦ Explain has asked for (Dec 3 2026), by `explainKey` (session, step or
 * subagent, depth). It owns each request, not the popup: closing the popup mid-answer still saves the answer
 * when it comes, and opening it again shows it.
 *
 * An answer already saved for the same key (AI POPUPS, mode 'explain-step') is shown instead of asking again;
 * only Ask again pays for a fresh one. Every fresh answer is saved.
 */
import { plainError } from '@/lib/requestJson';
import { create } from 'zustand';
import {
  explainKey,
  explainSelection,
  fetchExplanation,
  type ExplainDepth,
  type ExplainSubject,
} from '@/lib/stepExplain';
import { findExplanation, saveExplanation } from '@/lib/translationLog';

export type ExplainAnswer =
  | { status: 'loading' }
  | { status: 'done'; text: string; logUuid: string | null; /** Ask again is running; this answer stays meanwhile. */ refreshing?: boolean; /** Ask again failed; this answer stays. */ againError?: string }
  | { status: 'error'; error: string };

interface StepExplainState {
  answers: ReadonlyMap<string, ExplainAnswer>;
  /** Ask about `subject` at `depth`. `again` skips the kept and saved answers. */
  ask: (subject: ExplainSubject, depth: ExplainDepth, opts?: { again?: boolean }) => Promise<void>;
}

async function savedAnswer(sessionId: string, key: string): Promise<ExplainAnswer | null> {
  try {
    const row = await findExplanation(sessionId, key);
    return row?.response ? { status: 'done', text: row.response, logUuid: row.uuid } : null;
  } catch {
    // No IndexedDB here (a private window): ask instead.
    return null;
  }
}

export const useStepExplainStore = create<StepExplainState>((set, get) => {
  const put = (key: string, answer: ExplainAnswer) =>
    set((s) => ({ answers: new Map(s.answers).set(key, answer) }));

  return {
    answers: new Map(),

    async ask(subject, depth, opts = {}) {
      const key = explainKey(subject.sessionId, subject.target, depth);
      const current = get().answers.get(key);
      if (current?.status === 'loading' || (current?.status === 'done' && current.refreshing)) return;
      if (current?.status === 'done' && !opts.again) return;
      // Ask again keeps the answer on screen while it asks, and after a failure.
      const previous = opts.again && current?.status === 'done' ? current : null;
      put(key, previous ? { ...previous, refreshing: true, againError: undefined } : { status: 'loading' });

      if (!opts.again) {
        const saved = await savedAnswer(subject.sessionId, key);
        if (saved) {
          put(key, saved);
          return;
        }
      }

      let text: string;
      try {
        text = await fetchExplanation(subject.sessionId, subject.target, depth);
      } catch (err) {
        const error = plainError(err instanceof Error ? err.message : 'The explainer failed. Try again.');
        put(key, previous ? { ...previous, refreshing: false, againError: error } : { status: 'error', error });
        return;
      }
      // Shown even when saving fails: the answer was paid for.
      let logUuid: string | null = null;
      try {
        logUuid = await saveExplanation({
          key,
          selection: explainSelection(subject, depth),
          response: text,
          originSessionId: subject.sessionId,
          originProjectName: subject.projectName,
          originSessionTitle: subject.sessionTitle,
        });
      } catch {
        logUuid = null;
      }
      put(key, { status: 'done', text, logUuid });
    },
  };
});
