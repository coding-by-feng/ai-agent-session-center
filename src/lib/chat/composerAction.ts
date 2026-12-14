/**
 * composerAction.ts — what the phone composer's main button does (AASC-42). Pure.
 *
 *   waiting / idle      Send        sends now (POST /prompt, mode now)
 *     …queue waiting    Queue       behind the prompts the queue will still send
 *                                   (queueWaiting); a hold sends it ahead of them
 *                                   (mode now, confirmed: nothing runs to interrupt)
 *   working / prompting Queue       adds an active item to the session's queue,
 *                                   which the Mac's window sends when the turn
 *                                   ends; a hold offers Send now (interrupt, confirmed);
 *                                   Stop is offered beside it
 *   a card waits        Deny and tell Claude (a question: Send answer): the
 *                                   request is declined, then the text goes as a
 *                                   prompt; a hold offers the queue instead
 *   another device      the box is off, saying who drives
 *   connecting          Send        the Mac holds it until the agent is up, then types it
 *                                   (Nov 12 2026; it was refused); the model chip and the
 *                                   command sheet wait, saying why
 *   ended               nothing to send to, and why
 *   a Claude /btw       Ask         typed at once, mid-turn too (Dec 14 2026); a waiting card still comes first
 */
import type { DevicePresence, SessionEvent } from '@/types';
import type { CommandEntry } from '@/lib/commandIndex';

export type ComposerPrimary = 'send' | 'queue' | 'deny-and-tell';

/** What holding the main button offers: interrupt and send, send ahead of the queue, or queue. */
export type ComposerHold = 'send-now' | 'send-ahead' | 'queue';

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
  /** The box holds a Claude `/btw <question>` (isBtwText): asked at once, even mid-turn. */
  btw?: boolean;
}

export interface ComposerDecision {
  action: ComposerPrimary;
  label: string;
  /** The button may be pressed now. */
  canSend: boolean;
  /** Why it can't, even with something typed. */
  blockedReason?: string;
  /** Why the box itself is off. */
  fieldDisabledReason?: string;
  placeholder: string;
  /** What holding the button offers. */
  holdAction: ComposerHold | null;
  /** Said under the box when a queued prompt can't be sent yet. */
  queueNote?: string;
  /** Why the model chip and the command sheet are off while the main button still sends (the agent is starting). */
  chipsBlockedReason?: string;
}

export const NO_MAC_WINDOW_NOTE = 'Sent when AASC is open on your Mac';

const BUSY = new Set(['working', 'prompting']);

/**
 * A Claude `/btw <question>` (Dec 14 2026): a side question Claude answers WHILE it works, without touching the
 * turn. Queued, it would wait for the very turn it was meant to run beside, so the main button asks it at once.
 * Codex has no `/btw`. A bare `/btw` is not one (nothing to ask).
 */
export function isBtwText(text: string, cli: 'claude' | 'codex' | null): boolean {
  return cli === 'claude' && /^\/btw\s+\S/.test(text.trimStart());
}

export function composerAction(input: ComposerInput): ComposerDecision {
  const name = input.cli === 'codex' ? 'Codex' : input.cli === 'claude' ? 'Claude' : null;
  const reply = name ? `Reply to ${name}…` : 'Message the agent…';

  if (input.status === 'ended') {
    return { action: 'send', label: 'Send', canSend: false, fieldDisabledReason: 'This session has ended', placeholder: reply, holdAction: null };
  }
  if (input.spectator) {
    return {
      action: 'send',
      label: 'Send',
      canSend: false,
      fieldDisabledReason: `${input.driverLabel ?? 'Another device'} is driving`,
      placeholder: reply,
      holdAction: null,
    };
  }
  // A start the Mac never heard (startHeard false, terminal kept): its CLI may sit at a question with no hook,
  // where typed text would answer it. A card back WITHOUT a terminal still takes Send: the Mac relaunches it.
  if (input.startHeard === false) {
    return {
      action: 'send', label: 'Send', canSend: false, placeholder: reply, holdAction: null,
      blockedReason: 'Agent startup was not confirmed. Open Terminal to recover.',
    };
  }
  if (input.card) {
    const question = input.card.kind === 'question';
    return {
      action: 'deny-and-tell',
      label: question ? 'Send answer' : `Deny and tell ${name ?? 'the agent'}`,
      canSend: input.hasContent,
      placeholder: question ? 'Answer in your own words…' : `Tell ${name ?? 'the agent'} what to do instead…`,
      holdAction: 'queue',
    };
  }
  if (input.btw) {
    // Typed now even mid-turn: Claude answers a /btw beside the running turn (server: mode `now` types into the box).
    const placeholder = BUSY.has(input.status) && name ? `Queue a message for ${name}…` : reply;
    return {
      action: 'send', label: 'Ask', canSend: input.hasContent, placeholder, holdAction: null,
      ...(input.status === 'connecting' ? { chipsBlockedReason: 'The agent is still starting' } : {}),
    };
  }
  if (BUSY.has(input.status)) {
    return {
      action: 'queue',
      label: 'Queue',
      canSend: input.hasContent,
      placeholder: name ? `Queue a message for ${name}…` : 'Queue a message…',
      holdAction: 'send-now',
      ...(input.macWindowOpen ? {} : { queueNote: NO_MAC_WINDOW_NOTE }),
    };
  }
  if (input.status !== 'connecting' && (input.queueWaiting ?? 0) > 0) {
    // Behind what the queue will still send, not ahead of it.
    return {
      action: 'queue',
      label: 'Queue',
      canSend: input.hasContent,
      placeholder: name ? `Queue a message for ${name}…` : 'Queue a message…',
      holdAction: 'send-ahead',
      ...(input.macWindowOpen ? {} : { queueNote: NO_MAC_WINDOW_NOTE }),
    };
  }
  if (input.status === 'connecting') {
    // The Mac holds the prompt until the agent is up (server/promptRouter.ts), so Send works; a picker would not.
    return { action: 'send', label: 'Send', canSend: input.hasContent, chipsBlockedReason: 'The agent is still starting', placeholder: reply, holdAction: null };
  }
  return { action: 'send', label: 'Send', canSend: input.hasContent, placeholder: reply, holdAction: null };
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
