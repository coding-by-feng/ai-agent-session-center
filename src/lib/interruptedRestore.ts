/**
 * interruptedRestore — the reminder to continue sessions that quitting AASC cut off.
 *
 * Quitting the desktop app flushes the workspace snapshot (`app:before-close` →
 * `flushSave`), so each saved session carries the status it had at that moment. On
 * the next launch `useWorkspaceAutoLoad` restores them (`claude --resume …`), but a
 * resumed agent just sits at its prompt: the turn it was in the middle of is gone.
 * This module picks the ones that were mid-turn and asks the Mac to send each a
 * continuation prompt once its CLI has actually started again: by itself when the user
 * left "Continue the N that were working" on in the resume picker, else only after they
 * click Continue in the reminder modal, whose offer it holds.
 *
 * Kept free of React and of Three.js-touching imports so App.tsx can read the offer
 * without pulling anything heavy into the eager chunk; the modal itself is lazy.
 */
import { showToast } from '@/components/ui/ToastContainer';
import { detectCli } from '@/lib/cliDetect';
import { holdForContinue, releaseContinue } from '@/lib/continuingSessions';
import { promptOutcome, sendPrompt, waitForPrompt, type PromptErrorCode } from '@/lib/promptApi';
import { isSendableStatus, latestSessionStartAt } from '@/lib/queueScheduler';
import { useSessionStore } from '@/stores/sessionStore';
import type { SessionSnapshot } from '@/lib/workspaceSnapshot';

/**
 * Saved statuses that mean the turn was still running when AASC quit. `input` is left
 * out on purpose: the agent had asked the user something, and "continue" isn't an
 * answer. Idle, waiting and ended sessions had finished.
 */
export const INTERRUPTED_STATUSES: ReadonlySet<string> = new Set(['working', 'prompting', 'approval']);

export const CONTINUE_AFTER_RESTART_PROMPT =
  'AASC was restarted and interrupted your previous turn. ' +
  'Continue from exactly where you left off — do not restart the task and do not repeat completed work.';

/** How long after the resumed CLI's SessionStart before typing (its screen is still drawing). */
export const READY_SETTLE_MS = 3_000;
/** Each session's own CLI starts at once. A resume that hasn't started by now is left for the user to continue by hand. */
export const READY_TIMEOUT_MS = 3 * 60_000;
/** The Mac starts restored CLIs a few at a time (server/launchQueue.ts), so a large workspace gets longer. */
const LAUNCHES_AT_ONCE = 4;
const LAUNCH_SLOT_MS = 20_000;
export const readyTimeout = (restored: number): number => READY_TIMEOUT_MS + Math.floor(restored / LAUNCHES_AT_ONCE) * LAUNCH_SLOT_MS;
/** `/effort ultracode` is typed 2.5 s after Claude's banner (server/sshManager.ts): let it finish first. */
const ULTRACODE_SETTLE_MS = 10_000;
const POLL_MS = 1_000;
/** The queue stays held this long past the answer, until this window has seen the turn begin. */
const QUEUE_HOLD_AFTER_MS = 3_000;

export interface InterruptedItem {
  /** The restored terminal. Stable across the session's re-key (`term-*` → the CLI's id). */
  terminalId: string;
  title: string;
  /** The status saved at quit time. */
  status: string;
}

export interface InterruptedOffer {
  items: InterruptedItem[];
  /** When the restore began: a SessionStart before this belongs to the old process. */
  restoreStartedAt: number;
  /** How many sessions were reopened with them. */
  restored?: number;
}

type SavedTurn = Pick<SessionSnapshot, 'originalSessionId' | 'status'>;
/** Was its turn still running when AASC quit? */
export const wasWorking = (s: SavedTurn): boolean => s.status !== undefined && INTERRUPTED_STATUSES.has(s.status);
/** A saved id that names a conversation, not only a terminal: without one the session starts afresh. */
export const hasConversation = (id: string | undefined): boolean => !!id && !id.startsWith('term-') && /^[a-zA-Z0-9_-]+$/.test(id);
/** Can it be told to go on? Not one that starts afresh: it has nothing to go on with. */
export const canGoOn = (s: SavedTurn): boolean => wasWorking(s) && hasConversation(s.originalSessionId);

function folderName(dir: string | undefined): string {
  if (!dir) return '';
  const parts = dir.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** The restored sessions whose saved status says their turn was cut off, in restore order. */
export function pickInterrupted(
  created: ReadonlyArray<{ terminalId: string; snap: SessionSnapshot }>,
): InterruptedItem[] {
  return created
    .filter(({ snap }) => wasWorking(snap))
    .map(({ terminalId, snap }) => ({
      terminalId,
      title: snap.title?.trim() || folderName(snap.sshConfig?.workingDir) || 'Untitled session',
      status: snap.status as string,
    }));
}

interface ReadinessView {
  status: string;
  events?: ReadonlyArray<{ type: string; timestamp?: number; detail?: string }>;
  effortLevel?: string;
  startHeard?: boolean;
  /** Codex sends its first hook only at its first prompt. */
  codex?: boolean;
}

/**
 * Its resume failed and the shell started an empty conversation instead (`claude --resume … || claude`): there is nothing
 * to go on with. Claude's SessionStart says which it was; OpenCode's always says startup.
 */
const startedAfresh = (s: ReadinessView, at: number): boolean =>
  s.events?.some((e) => e.type === 'SessionStart' && (e.timestamp ?? 0) >= at && e.detail === 'Session started (startup)') ?? false;

/** Someone, or something else, has already given it work since the restore. */
const promptedSince = (s: ReadinessView, at: number): boolean =>
  s.events?.some((e) => e.type === 'UserPromptSubmit' && (e.timestamp ?? 0) >= at) ?? false;

/**
 * Has the resumed CLI started (a SessionStart since the restore began, still its latest
 * meaningful event), settled for READY_SETTLE_MS, and is it waiting for a prompt? A
 * restored card can read `idle` before `claude --resume` has drawn anything; typing
 * then would land in the shell. Codex reports no start, so the server's word counts: it
 * leaves `connecting` once its input row is drawn (server/codexReadyWatch.ts), and one it
 * could not confirm carries `startHeard: false`.
 */
export function isReadyToContinue(session: ReadinessView | undefined, restoreStartedAt: number, now: number): boolean {
  if (!session) return false;
  if (!isSendableStatus(session.status)) return false;
  if (session.codex) return session.startHeard !== false && !promptedSince(session, restoreStartedAt);
  const startedAt = latestSessionStartAt(session.events);
  if (startedAt === null || startedAt < restoreStartedAt) return false;
  return now - startedAt >= (session.effortLevel === 'ultracode' ? ULTRACODE_SETTLE_MS : READY_SETTLE_MS);
}

// ---------------------------------------------------------------------------
// The offer: set by the restore, read by the (lazy) modal. Held until dismissed,
// so a modal that mounts after the restore finished still sees it.
// ---------------------------------------------------------------------------

let offer: InterruptedOffer | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

export function offerInterrupted(next: InterruptedOffer): void {
  if (next.items.length === 0) return;
  offer = next;
  notify();
}

export function dismissInterrupted(): void {
  if (offer === null) return;
  offer = null;
  notify();
}

export function getInterruptedOffer(): InterruptedOffer | null {
  return offer;
}

export function subscribeInterrupted(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// The runner: after the user's click, continue each session once it is ready.
// ---------------------------------------------------------------------------

/** By its terminal: the card's id changes when the resumed CLI reports in (`term-*` → the CLI's id). */
function sessionOnTerminal(terminalId: string) {
  for (const s of useSessionStore.getState().sessions.values()) {
    if (s.terminalId === terminalId) return s;
  }
  return undefined;
}

/** The Mac's refusals that pass by themselves. */
const ASK_AGAIN: ReadonlySet<PromptErrorCode> = new Set(['agent_not_ready', 'busy', 'rate_limited']);

/** One session: the Mac types the prompt and says whether the agent took it (server/promptSubmit.ts). */
async function sendContinue(sessionId: string): Promise<'sent' | 'not-sent' | 'later'> {
  const posted = await sendPrompt(sessionId, { text: CONTINUE_AFTER_RESTART_PROMPT, mode: 'now' });
  if (!posted.ok) return ASK_AGAIN.has(posted.error.code) ? 'later' : 'not-sent';
  return promptOutcome(await waitForPrompt(sessionId, posted.key)).ok ? 'sent' : 'not-sent';
}

const plural = (n: number) => `${n} session${n === 1 ? '' : 's'}`;

/** One toast: how many go on, and which ones are left for the person. */
function sayWhatHappened(sent: readonly string[], left: readonly string[]): void {
  const went = `Sent "continue" to ${plural(sent.length)}.`;
  if (left.length === 0) {
    showToast(went, 'success');
    return;
  }
  const names = left.slice(0, 3).join(', ') + (left.length > 3 ? '…' : '');
  showToast(`${sent.length > 0 ? `${went} ` : ''}Continue by hand: ${names}`, 'warning', 10_000);
}

/**
 * Send the continuation prompt to each session once it is ready, side by side; one that isn't ready within
 * `readyTimeout`, or whose agent didn't take the prompt, is left for the person.
 */
export async function continueInterrupted(
  items: readonly InterruptedItem[],
  restoreStartedAt: number,
  restored = items.length,
): Promise<{ sent: string[]; left: string[] }> {
  const deadline = Date.now() + readyTimeout(restored);
  const waiting = new Map(items.map((i) => [i.terminalId, i]));
  for (const { terminalId } of items) holdForContinue(terminalId);
  const sent: string[] = [];
  const left: string[] = [];

  const start = async (item: InterruptedItem, sessionId: string): Promise<void> => {
    const end = await sendContinue(sessionId).catch((): 'not-sent' => 'not-sent');
    if (end === 'later') {
      waiting.set(item.terminalId, item);
      return;
    }
    (end === 'sent' ? sent : left).push(item.title);
    setTimeout(() => releaseContinue(item.terminalId), QUEUE_HOLD_AFTER_MS);
  };
  const running = new Set<Promise<void>>();

  while ((waiting.size > 0 || running.size > 0) && Date.now() <= deadline) {
    for (const item of [...waiting.values()]) {
      const session = sessionOnTerminal(item.terminalId);
      if (!session) continue;
      if (promptedSince(session, restoreStartedAt)) {
        // The person was quicker: it is working on what they typed.
        waiting.delete(item.terminalId);
        releaseContinue(item.terminalId);
        continue;
      }
      const cli = detectCli(session);
      if (cli === 'claude' && startedAfresh(session, restoreStartedAt)) {
        waiting.delete(item.terminalId);
        left.push(item.title);
        releaseContinue(item.terminalId);
        continue;
      }
      const view = { ...session, codex: cli === 'codex' };
      if (!isReadyToContinue(view, restoreStartedAt, Date.now())) continue;
      waiting.delete(item.terminalId);
      const run = start(item, session.sessionId).finally(() => running.delete(run));
      running.add(run);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  await Promise.all(running);
  for (const item of waiting.values()) {
    left.push(item.title);
    releaseContinue(item.terminalId);
  }

  if (sent.length + left.length > 0) sayWhatHappened(sent, left);
  return { sent, left };
}
