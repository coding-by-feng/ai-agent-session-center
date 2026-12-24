/**
 * composerAction.ts — what the message box's two buttons do (AASC-42; two fixed buttons since Dec 24 2026). Pure.
 *
 *   Send   goes to the agent now (POST /prompt). While it works it gets the message without being stopped, ahead of
 *          whatever waits in the queue. While a card waits it is the card's answer: "Answer" for a question, "Deny and
 *          tell" for an approval (the request is declined, then the text goes as a prompt).
 *   Q      only ever adds to the session's queue, which sends it when the turn ends.
 *
 *   connecting       Send works: the Mac holds the message until the agent is up (Nov 12 2026); a `/model` can't wait so
 *   another device   the box is off, saying who drives
 *   ended            nothing to send to, and why
 */
import type { DevicePresence, SessionEvent } from '@/types';
import type { CommandEntry } from '@/lib/commandIndex';

export type ComposerPrimary = 'send' | 'deny-and-tell';

export interface ComposerInput {
  status: string;
  /** False after startup timed out without confirmation. */
  startHeard?: boolean;
  cli: 'claude' | 'codex' | null;
  /** Text or photos in the box. */
  hasContent: boolean;
  /** Another device drives the session: this phone's keystrokes are refused. */
  spectator: boolean;
  driverLabel?: string;
  /** The waiting card on show (waitingCardModel), if any. */
  card: { kind: 'permission' | 'question' | 'plan' | 'guess' } | null;
  /** Some AASC window is up to send the queue (macWindowOpen). */
  macWindowOpen: boolean;
  /** Prompts the session's queue will still send by itself (queueWaiting). */
  queueWaiting?: number;
}

export interface ComposerDecision {
  action: ComposerPrimary;
  /** What Send says when it is more than an arrow. */
  label: 'Answer' | 'Deny and tell' | null;
  /** Its spoken name. */
  name: string;
  canSend: boolean;
  /** Q may be pressed now. */
  canQueue: boolean;
  /** Why neither can, even with something typed. */
  blockedReason?: string;
  /** Why the box itself is off. */
  fieldDisabledReason?: string;
  placeholder: string;
  /** Said under the box when what waits in the queue can't be sent yet. */
  queueNote?: string;
  /** Why model and effort can't be changed while Send still works (the agent is starting). */
  chipsBlockedReason?: string;
  /** A command (`/model sonnet`) has to wait in the queue: a turn or a dialog would take it now. */
  commandsWait: boolean;
}

export const NO_MAC_WINDOW_NOTE = 'Sent when AASC is open on your Mac';

const BUSY = new Set(['working', 'prompting']);

export function composerAction(input: ComposerInput): ComposerDecision {
  const cliName = input.cli === 'codex' ? 'Codex' : input.cli === 'claude' ? 'Claude' : null;
  const agent = cliName ?? 'the agent';
  const busy = BUSY.has(input.status);
  const send: ComposerDecision = {
    action: 'send',
    label: null,
    name: `Send to ${agent} now`,
    canSend: input.hasContent,
    canQueue: input.hasContent,
    placeholder: busy ? `Message ${agent}…` : cliName ? `Reply to ${cliName}…` : 'Message the agent…',
    commandsWait: busy,
    ...((input.queueWaiting ?? 0) > 0 && !input.macWindowOpen ? { queueNote: NO_MAC_WINDOW_NOTE } : {}),
  };
  const off = { canSend: false, canQueue: false };

  if (input.status === 'ended') return { ...send, ...off, fieldDisabledReason: 'This session has ended' };
  if (input.spectator) return { ...send, ...off, fieldDisabledReason: `${input.driverLabel ?? 'Another device'} is driving` };
  // A start the Mac never heard (startHeard false, terminal kept): its CLI may sit at a question with no hook,
  // where typed text would answer it. A card back WITHOUT a terminal still takes Send: the Mac relaunches it.
  if (input.startHeard === false) return { ...send, ...off, blockedReason: 'Agent startup was not confirmed. Open Terminal to recover.' };
  if (input.card) {
    const question = input.card.kind === 'question';
    return {
      ...send,
      action: 'deny-and-tell',
      label: question ? 'Answer' : 'Deny and tell',
      name: question ? `Answer ${agent}` : `Deny and tell ${agent}`,
      placeholder: question ? 'Answer in your own words…' : `Tell ${agent} what to do instead…`,
      commandsWait: true,
    };
  }
  // The Mac holds the prompt until the agent is up (server/promptRouter.ts), so Send works; a picker would not.
  if (input.status === 'connecting') return { ...send, chipsBlockedReason: 'The agent is still starting' };
  return send;
}

/**
 * Is an AASC window up to send queued prompts (feature 72: the Mac's window
 * fires the queue)? Yes while another device writes the workspace: a local
 * window wins that role whenever one is connected (presenceManager). When this
 * phone is the only writer left, nobody will send them. Before presence has
 * arrived, assume yes: a false alarm on every load would teach people to ignore it.
 */
export function macWindowOpen(
  presence: { received: boolean; workspaceWriter: string | null; devices: readonly DevicePresence[] },
  myClientId: string,
): boolean {
  if (!presence.received) return true;
  return presence.workspaceWriter !== null && presence.workspaceWriter !== myClientId;
}

/** The tool a working session is in the middle of (its last event a PreToolUse), else null: Stop confirms then. */
export function runningTool(session: { status: string; events?: readonly SessionEvent[] }): string | null {
  if (session.status !== 'working') return null;
  const last = session.events?.[session.events.length - 1];
  if (!last || last.type !== 'PreToolUse') return null;
  return last.detail.split(':')[0].trim() || 'a tool';
}

/**
 * A command that opens a picker in the terminal, which the composer offers as a
 * sheet instead (`/model` → the model list → `/model sonnet`); the Mac refuses
 * them bare (400 needs_argument). Codex has no /effort.
 */
export function pickerSheetFor(entry: Pick<CommandEntry, 'name' | 'kind' | 'source' | 'cli'>): 'model' | 'effort' | null {
  if (entry.kind !== 'command' || entry.source !== 'builtin') return null;
  if (entry.name === 'model') return 'model';
  if (entry.name === 'effort' && entry.cli === 'claude') return 'effort';
  return null;
}

/** The picker a typed `/model` or `/effort` (with nothing after it) opens, else null. */
export function pickerSheetForText(text: string, cli: 'claude' | 'codex' | null): 'model' | 'effort' | null {
  const match = /^\s*\/(model|effort)\s*$/.exec(text);
  if (!match) return null;
  if (match[1] === 'effort' && cli === 'codex') return null;
  return match[1] as 'model' | 'effort';
}
