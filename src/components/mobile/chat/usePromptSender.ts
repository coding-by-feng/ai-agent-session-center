/**
 * usePromptSender — how the chat delivers a message (AASC-42).
 *
 * - send: the Mac's confirmed send (promptApi). It answers once the Mac has the message: until then the message stays in
 *   the box, and a refusal leaves it there. From then on the chat shows it as a bubble, and the Mac keeps it: one the
 *   agent doesn't take goes first in the session's queue (Dec 24 2026), whoever is looking. So nothing comes back into
 *   the box, except from a Mac too old to keep it. Only the newest send speaks on the status line, and leaving the chat
 *   stops the polling.
 * - queue: an item on the session's queue, once the Mac says it holds it.
 * - denyAndTell: decline the waiting request through its card's route, give the CLI a moment to close the dialog, then
 *   send the text as a prompt. If the dialog is still up, the prompt goes as `interrupt` (the Mac presses Esc, which is
 *   "No", then types).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PendingRequest } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { queueIdNow, useQueueStore, type QueueImageAttachment, type QueueItem, type QueueOnServer } from '@/stores/queueStore';
import { usePendingSendStore } from '@/stores/pendingSendStore';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { showToast } from '@/components/ui/ToastContainer';
import { answerRequest } from '@/lib/chat/answerApi';
import { itemNow } from '@/lib/queueEdit';
import { promptOutcome, sendPrompt, waitForPrompt, type PromptError, type PromptMode } from '@/lib/promptApi';

export type SendPhase =
  | { phase: 'idle' }
  | { phase: 'sending' }
  | { phase: 'pending'; slow?: boolean }
  | { phase: 'sent'; queued: boolean }
  | { phase: 'failed'; message: string; error?: PromptError }
  /** No word from the Mac, which may still send it: nothing to retry. */
  | { phase: 'unsure'; message: string };

export interface OutgoingMessage {
  text: string;
  images?: readonly QueueImageAttachment[];
}

export interface SendResult {
  /** The Mac has it. */
  ok: boolean;
  error?: PromptError;
  /** The screen went away while it waited: the Mac has the message, nothing failed. */
  aborted?: true;
}

/** Said while the message is still in the box: the Mac can't be reached, or wouldn't store it. */
export const NOT_SAVED = 'Your Mac didn’t save it. Your message is still here.';

const failureWords = (error: PromptError): string => (error.code === 'network' || error.code === 'failed' ? NOT_SAVED : error.message);

/**
 * What the status line says about a send: the composer's, and a chat question card's (Nov 2 2026). `starting`: the
 * session's agent isn't up yet (connecting, or no terminal), so the Mac starts it and holds the prompt (Nov 12 2026).
 */
export function sendStatusLine(state: SendPhase, cliName: string, starting = false): string | null {
  switch (state.phase) {
    case 'sending': return 'Sending…';
    case 'pending':
      if (starting) return state.slow ? `Still waiting for ${cliName} to start…` : `Starting ${cliName}… your message goes in when it’s ready`;
      return state.slow ? `Still waiting for ${cliName} to take it…` : `Sent to your Mac · waiting for ${cliName} to take it…`;
    case 'sent': return state.queued ? 'Added to queue' : 'Sent';
    case 'failed': return state.message;
    case 'unsure': return state.message;
    default: return null;
  }
}

/** How long "Sent" / "Queued" stays before the line clears. */
const DONE_LINGER_MS = 2500;
/** How long a declined dialog gets to close before the prompt is sent anyway (as an interrupt). */
const DIALOG_CLOSE_WAIT_MS = 3000;
const DIALOG_STATUSES = new Set(['approval', 'input']);

/** How long the Mac has to say that it holds a queued message: long enough to carry its photos over a slow link. */
const QUEUE_SAVE_WAIT_MS = 30_000;

let nextQueueId = Date.now();

/** Save the queue and say whether the Mac holds it, or `unreachable` when that takes too long. */
function saveQueue(sessionId: string): Promise<QueueOnServer> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ state: 'unreachable' }), QUEUE_SAVE_WAIT_MS);
    void useQueueStore.getState().saveNow(sessionId).then((saved) => {
      clearTimeout(timer);
      resolve(saved);
    });
  });
}

/** Resolves true once the session's status passes `test`, false after `timeoutMs`. */
function whenSession(sessionId: string, test: (status: string) => boolean, timeoutMs: number): Promise<boolean> {
  const now = useSessionStore.getState().sessions.get(sessionId);
  if (!now || test(now.status)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsubscribe();
      resolve(false);
    }, timeoutMs);
    const unsubscribe = useSessionStore.subscribe((state) => {
      const s = state.sessions.get(sessionId);
      if (!s || test(s.status)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(true);
      }
    });
  });
}

export function usePromptSender(sessionId: string) {
  const [state, setState] = useState<SendPhase>({ phase: 'idle' });
  const mounted = useRef(true);
  const lingerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Aborted when the composer goes away: its polls stop with it.
  const polls = useRef<AbortController | null>(null);
  // The newest send (or queue): only it may change the status line.
  const latest = useRef(0);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    polls.current = controller;
    return () => {
      mounted.current = false;
      controller.abort();
      if (lingerTimer.current) clearTimeout(lingerTimer.current);
    };
  }, []);

  const update = useCallback((next: SendPhase) => {
    if (!mounted.current) return;
    if (lingerTimer.current) clearTimeout(lingerTimer.current);
    setState(next);
    if (next.phase === 'sent') {
      lingerTimer.current = setTimeout(() => { if (mounted.current) setState({ phase: 'idle' }); }, DONE_LINGER_MS);
    }
  }, []);

  const dismiss = useCallback(() => update({ phase: 'idle' }), [update]);

  /** A Mac that doesn't keep messages (an older AASC) lost this one: the text goes back into the box. */
  const putBack = useCallback((message: OutgoingMessage) => {
    useComposerDraftStore.getState().appendToDraft(queueIdNow(sessionId), message.text);
  }, [sessionId]);

  /** A status-line writer for one send: silent once a newer one has started. */
  const claimLine = useCallback(() => {
    const mine = ++latest.current;
    return (next: SendPhase) => { if (mine === latest.current) update(next); };
  }, [update]);

  const send = useCallback(async (message: OutgoingMessage, mode: PromptMode = 'now'): Promise<SendResult> => {
    const line = claimLine();
    line({ phase: 'sending' });
    const result = await sendPrompt(sessionId, { text: message.text, images: message.images, mode, ifNotTaken: 'queue' });
    if (!result.ok) {
      line({ phase: 'failed', message: failureWords(result.error), error: result.error });
      return { ok: false, error: result.error };
    }
    const { key, kept = false } = result;
    const bubbles = usePendingSendStore.getState();
    // The session may have changed its id while the Mac answered: the bubble goes where the chat is now.
    bubbles.add(queueIdNow(sessionId), { id: key, text: message.text, images: message.images?.length ?? 0 });
    line({ phase: 'pending' });
    void waitForPrompt(sessionId, key, {
      signal: polls.current?.signal,
      onSlow: () => line({ phase: 'pending', slow: true }),
    }).then((final) => {
      if (final === 'aborted') return;
      const outcome = promptOutcome(final, message.text);
      if (outcome.ok) {
        navigator.vibrate?.(10);
        line({ phase: 'sent', queued: false });
        return;
      }
      if (final === 'queued') bubbles.drop(queueIdNow(sessionId), key);
      if (outcome.unsure) {
        // Kept: it is in the chat or in the queue, which say so themselves.
        line(kept || final === 'queued' ? { phase: 'idle' } : { phase: 'unsure', message: outcome.message });
        return;
      }
      bubbles.drop(queueIdNow(sessionId), key);
      putBack(message);
      showToast(`${outcome.message} Your message is back in the box.`, 'error', 6000);
      line({ phase: 'failed', message: outcome.message });
    });
    return { ok: true };
  }, [sessionId, claimLine, putBack]);

  /**
   * Several commands, one after the other (the Model and effort sheet's \`/model\` then \`/effort\`):
   * the Mac refuses a second prompt while the first is still being typed, so each waits until
   * the one before has landed. Stops at the first that fails, saying so on the status line.
   */
  const sendInOrder = useCallback(async (messages: OutgoingMessage[]): Promise<SendResult> => {
    const line = claimLine();
    for (const message of messages) {
      line({ phase: 'sending' });
      const result = await sendPrompt(sessionId, { text: message.text, mode: 'now' });
      if (!result.ok) {
        line({ phase: 'failed', message: result.error.message, error: result.error });
        return { ok: false, error: result.error };
      }
      line({ phase: 'pending' });
      const final = await waitForPrompt(sessionId, result.key, {
        signal: polls.current?.signal,
        onSlow: () => line({ phase: 'pending', slow: true }),
      });
      if (final === 'aborted') return { ok: false, aborted: true };
      const outcome = promptOutcome(final, message.text);
      if (!outcome.ok) {
        line(outcome.unsure ? { phase: 'unsure', message: outcome.message } : { phase: 'failed', message: outcome.message });
        return { ok: false };
      }
    }
    navigator.vibrate?.(10);
    line({ phase: 'sent', queued: false });
    return { ok: true };
  }, [sessionId, claimLine]);

  const queue = useCallback(async (message: OutgoingMessage): Promise<SendResult> => {
    const line = claimLine();
    line({ phase: 'sending' });
    const store = useQueueStore.getState();
    const id = queueIdNow(sessionId);
    const item: QueueItem = {
      id: nextQueueId++,
      sessionId: id,
      text: message.text,
      position: (store.queues.get(id) ?? []).length,
      createdAt: Date.now(),
      ...(message.images && message.images.length > 0 ? { images: [...message.images] } : {}),
      type: 'once',
      nextFireAt: 0,
    };
    store.add(id, item);
    const saved = await saveQueue(id);
    const now = itemNow(useQueueStore.getState().queues, id, item.id);
    // Gone, or being sent: the Mac had it, whatever became of the answer.
    if (saved.state === 'held' || !now || now.send) {
      line({ phase: 'sent', queued: true });
      return { ok: true };
    }
    store.remove(queueIdNow(id), item.id);
    line({ phase: 'failed', message: saved.state === 'too-large' ? 'The photos in this queue are too large to save. Your message is still here.' : NOT_SAVED });
    return { ok: false };
  }, [sessionId, claimLine]);

  const denyAndTell = useCallback(async (message: OutgoingMessage, request: PendingRequest | null | undefined): Promise<SendResult> => {
    const line = claimLine();
    line({ phase: 'sending' });
    const answerable = !!request && request.source !== 'timer' && request.source !== 'notification' && !request.ambiguous;
    if (request && answerable) {
      const denied = await answerRequest(sessionId, request.id, { choice: 'deny' });
      // Stale (answered meanwhile) or not answerable here (the interrupt's Esc is the
      // "No" then): go on. Anything else stops here, with the text still in the box.
      if (!denied.ok && denied.code !== 'stale' && !denied.terminalOnly) {
        line({ phase: 'failed', message: denied.message });
        return { ok: false };
      }
    }
    const closed = await whenSession(sessionId, (status) => !DIALOG_STATUSES.has(status), answerable ? DIALOG_CLOSE_WAIT_MS : 0);
    return send(message, closed ? 'now' : 'interrupt');
  }, [sessionId, send, claimLine]);

  return { state, send, sendInOrder, queue, denyAndTell, dismiss };
}
