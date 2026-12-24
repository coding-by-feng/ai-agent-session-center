// promptRouter.ts — POST /api/sessions/:id/prompt: a prompt the Mac types and confirms (AASC-42).
//
// The phone sends intent, not bytes: the text, the ids of images it uploaded, `now`
// or `interrupt`, and a request key. The Mac builds the PTY writes itself
// (promptSubmit.ts), so control bytes in the text never reach the terminal, and only
// images it saved itself can be typed.
//
// Checked the way a terminal write is (POST /terminals/:id/write and the phone
// profile's `type` rule), before anything is typed (promptGate.ts, which the queue asks too):
//   - the session must be visible to the caller: apiRouter's own /sessions/:id gate,
//     404 for hidden and unknown alike;
//   - its agent must be the terminal's foreground program, or the text would run in
//     the shell underneath: 409 AGENT_NOT_RUNNING (also for an ended session). An agent opened over
//     SSH or in tmux runs behind that program: the sender looks for it on the screen (agentPlace.ts),
//     and a central is refused;
//   - a session still starting (`connecting`) may be showing a dialog that fires no
//     hook (trusting the folder): 409 agent_not_ready; so may any card whose terminal AASC
//     has not heard a hook from (a timeout-idle CLI, a shell card the person started a CLI
//     in), so a central's prompt, `interrupt` too, is 409 not_started unless the terminal
//     was heard, whatever the card's command (Rulings P4-35, P4-41, P4-50);
//   - `now` never types into an open dialog (approval or a question), where the text
//     could pick an option: 409 awaiting_answer (`interrupt` declines it first);
//   - one prompt may wait behind the one being typed into a terminal, no more: 409 busy;
//   - a picker-opening slash command needs its argument (`/model sonnet`): 400 needs_argument;
//   - with `startAgent` wired (Nov 12 2026), a person's prompt is not refused for an agent that hasn't started: to a
//     card still `connecting`, or to a card with no terminal that can relaunch (an SSH config or a captured
//     startupCommand; not ended), it is accepted and held. The card is started the way RECONNECT starts it (a start
//     already under way is joined), the prompt waits until its agent is in front and AASC has heard a hook from its
//     terminal (so it never answers a folder-trust dialog), at most AGENT_START_WAIT_MS, and is then typed as `now`.
//     A start that fails or never gets there ends the key `failed` with nothing typed, so a retry sends it. A
//     central's prompt is never held and never starts a card;
//   - a remote caller must be able to drive the session (the control baton): 423
//     control_held, with who holds it. The Mac itself is not arbitrated, as for writes.
//     While the send runs, a remote caller's prompt stops as soon as it may no longer
//     drive the session, the session stops being shared, or its sign-in ends.
//   - a central's prompt (an `mcp:` caller on this Mac, Ruling 51) stops the same way, as
//     soon as the session goes hands-off, a person drives it (HUMAN_ACTIVE_MS), or the
//     person stops it with Esc; the key's outcome then says `stoppedBy`. The cancel stamp
//     its own `interrupt` Esc causes is not the person's (server/mcp/escHold.ts).
// A paired phone's per-minute budget is the phone profile's (`prompt` rule).
//
// Then 202 at once; the send and its confirmation run in the background
// (promptSubmit.ts checks again before every keystroke). A repeated key answers with
// the first answer without sending again, unless that send ended before typing a
// thing: then the repeat sends it. The same key with a different prompt is a client
// bug and gets 409 key_reused rather than a silent drop. GET with the key says what
// became of the prompt and, when the terminal showed it, `why` it wasn't sent
// (promptScreenGuard.ts): `question`, `in-box`, `not-shown` or `no-agent`.
//
// A chat's message says `ifNotTaken: 'queue'` (Dec 24 2026): its box empties at the 202 (`kept: true`), so from then on
// the Mac keeps the message, and one the agent didn't take goes first in the session's queue (untakenPrompts.ts); GET
// then says `queued: true`. Sent while the agent asks something only its terminal shows, it is queued at once and goes
// out after the answer.
//
// Mounted in front of the main API router, so it applies the visibility gate itself.

import { createHash } from 'crypto';
import { Router } from 'express';
import type { Request, Response, RequestHandler } from 'express';
import { z } from 'zod';
import { agentPlace } from './agentPlace.js';
import log from './logger.js';
import { createPromptGate, sendRefusal, SENDABLE_STATUSES, type PromptGateDeps, type PromptGateSession, type PromptStopReason, type SendRails } from './promptGate.js';
import { createPromptKeyCache, type PromptOutcome, type PromptProblem, type PromptResult, type PromptSubmitter } from './promptSubmit.js';
import { cleanPromptText } from './promptText.js';
import { SESSION_STATUS } from './constants.js';
import { centralEscBook } from './mcp/escHold.js';
import type { UntakenPrompts } from './untakenPrompts.js';

/** What the route reads of a session. */
export type PromptRouterSession = PromptGateSession;

export interface PromptRouterDeps extends PromptGateDeps {
  /** apiRouter's /sessions/:id visibility gate. */
  requireVisibleSession: RequestHandler;
  /** The path of an uploaded queue image, by id, or null when it is gone. */
  resolveImage(id: string): string | null;
  submitter: Pick<PromptSubmitter, 'submit' | 'hasRoom'>;
  /** A central is about to press Esc there (its `interrupt` prompt); the server's book by default. */
  noteCentralEsc?(sessionId: string, terminalId: string | null): void;
  /**
   * Start the card's agent in a new terminal, as RECONNECT does (joining a start already under way); true once its
   * terminal is open. Absent: a person's prompt to an agent that hasn't started is refused, as before Nov 12 2026.
   */
  startAgent?(sessionId: string, req: Request): Promise<boolean>;
  /** Keeps a chat's message until the agent took it. Absent: a message says so only through its key. */
  untaken?: Pick<UntakenPrompts, 'accepted' | 'ended'>;
  /** Is the question open there one that only the terminal shows (no hook reported it)? */
  asksInTerminal?(sessionId: string): boolean;
  /** How long a held prompt waits for the agent (AGENT_START_WAIT_MS), and how often it looks; tests shorten them. */
  agentStartWaitMs?: number;
  agentStartPollMs?: number;
}

/**
 * The longest a prompt held for a starting agent waits for it: a cold `claude` with its MCP servers and plugins can
 * take most of a minute on a small server. The phone keeps asking for 5 minutes (PROMPT_POLL_TIMEOUT_MS).
 */
export const AGENT_START_WAIT_MS = 90_000;
export const AGENT_START_POLL_MS = 500;

/** Prompt images per send, as the phone's composer allows (src/lib/promptApi.ts; 10 since Oct 21 2026, was 4). */
export const MAX_PROMPT_IMAGES = 10;
export const MAX_PROMPT_TEXT = 65_536;

/**
 * Slash commands that open a picker, a dialog or a panel when sent with no argument
 * (Claude Code and Codex). The Mac never confirms a slash command, so the next prompt
 * would land in that picker. The phone's sheet sends them with their argument
 * (`/model sonnet`, `/effort high`), as the desktop queue's chips do.
 */
const BARE_PICKER_COMMANDS: ReadonlySet<string> = new Set([
  'model', 'effort', 'resume', 'config', 'settings', 'permissions', 'allowed-tools', 'agents', 'mcp', 'hooks',
  'memory', 'theme', 'output-style', 'add-dir', 'login', 'logout', 'export', 'status', 'help', 'doctor', 'ide',
  'plugin', 'plugins', 'rewind', 'terminal-setup', 'privacy-settings', 'install-github-app', 'bashes', 'usage',
  'context', 'feedback', 'bug', 'approvals', 'mention', 'diff',
]);

/** Is this a picker-opening slash command with no argument? */
export function isBarePickerCommand(text: string): boolean {
  const match = /^\/([A-Za-z][\w:-]*)$/.exec(text.trim());
  return !!match && BARE_PICKER_COMMANDS.has(match[1].toLowerCase());
}

export { cleanPromptText };

/** A request key: what the phone names a prompt by, to retry it and to ask what became of it. */
const PROMPT_KEY_RE = /^[A-Za-z0-9._:-]+$/;

// Text may be empty when images ride along (Nov 8 2026: a photo is a prompt on its own); a message with neither is refused.
const promptBodySchema = z.object({
  text: z.string().max(MAX_PROMPT_TEXT).default('').transform(cleanPromptText),
  images: z.array(z.string().max(80)).max(MAX_PROMPT_IMAGES).default([]),
  mode: z.enum(['now', 'interrupt']).default('now'),
  key: z.string().min(8).max(64).regex(PROMPT_KEY_RE, 'Letters, digits and . _ : - only'),
  ifNotTaken: z.literal('queue').optional(),
}).refine((b) => b.text.trim() !== '' || b.images.length > 0, { message: 'Type a prompt', path: ['text'] });

const str = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');

interface Accepted {
  success: true;
  data: { accepted: true; key: string; kept?: true };
}

/** Where a prompt is: still being typed and confirmed, or how it ended. */
export type PromptState = 'pending' | PromptOutcome;

/** A request key's first use: what was answered, for which session, and how the send went. */
interface KeyRecord {
  body: Accepted;
  digest: string;
  /** The id the phone used, and the session's own id at that moment (it re-keys later). */
  sessionParam: string;
  sessionId: string;
  state: PromptState;
  /** Which send of this key the record is about (a key may be sent again, see `retryable`). */
  sendId: number;
  /** The send ended before typing anything: a repeat sends it again instead of replaying. */
  retryable: boolean;
  /** A central's send its rails stopped, and why. */
  stoppedBy: PromptStopReason | null;
  /** What the terminal showed when it wasn't sent: a question open, the text still in the input box, or no text at all. */
  why: PromptProblem | null;
  /**
   * Held for an agent that hadn't started: its own start gives the card a new terminal, so a repeat of the key (a
   * lost 202) carries another terminal in its digest. It is the same request when `contentDigest` matches.
   */
  held: boolean;
  contentDigest: string;
  /** The agent didn't take it, and it is in the session's queue now. */
  queued: boolean;
}

/**
 * What a key was first used for: a repeat must be the same request. By terminal, not
 * by the id in the path: that one changes when the session re-keys (term-* → the
 * CLI's id, a /clear), and a retry after it is still the same prompt.
 */
function requestDigest(terminalId: string, text: string, images: readonly string[], mode: string): string {
  return createHash('sha256').update(JSON.stringify([terminalId, text, images, mode])).digest('hex');
}

/** The prompt alone, whatever terminal it was for: what a held prompt's repeat is matched on. */
function contentDigestOf(text: string, images: readonly string[], mode: string): string {
  return createHash('sha256').update(JSON.stringify([text, images, mode])).digest('hex');
}

/**
 * Prompts one card may hold while its agent starts: as many as a terminal takes (one typing, one behind it,
 * promptSubmit's MAX_PER_TERMINAL). More get 409 busy, as a full terminal does.
 */
export const MAX_HELD_PER_CARD = 2;

const refuse = (res: Response, status: number, code: string, error: string): void => sendRefusal(res, { status, code, error });

const railsOf = ({ mayDrive, behind }: SendRails): SendRails => ({ ...(mayDrive ? { mayDrive } : {}), ...(behind ? { behind } : {}) });

export function createPromptRouter(deps: PromptRouterDeps): Router {
  const router = Router();
  // Keyed by the request key alone: it survives the session's re-key (term-* → the CLI's id).
  const answered = createPromptKeyCache<KeyRecord>();
  /** Prompts each card holds while its agent starts (MAX_HELD_PER_CARD), by the card's id when it was held. */
  const heldPerCard = new Map<string, number>();
  let sends = 0;
  const now = deps.now ?? Date.now;
  const gate = createPromptGate(deps);
  const noteCentralEsc = deps.noteCentralEsc ?? ((sessionId, terminalId) => centralEscBook.note(sessionId, terminalId));
  const startWaitMs = deps.agentStartWaitMs ?? AGENT_START_WAIT_MS;
  const startPollMs = deps.agentStartPollMs ?? AGENT_START_POLL_MS;
  /** Is the card's agent up and listening: in front of its terminal, heard from, and in a state typing reaches? */
  const agentReady = (s: PromptRouterSession): s is PromptRouterSession & { terminalId: string } =>
    !!s.terminalId && s.status !== SESSION_STATUS.CONNECTING && SENDABLE_STATUSES.has(s.status)
    && deps.terminalExists(s.terminalId) && agentPlace(deps.foregroundProcess(s.terminalId)) !== 'none' && gate.heard(s.terminalId);
  /**
   * A held prompt's wait: start the card when asked, then look until its agent is ready. Answers the card as it is
   * then (its id may have changed: term-* re-keys to the CLI's), or null when it ended, vanished or took too long.
   */
  const awaitAgent = async (sessionId: string, start: boolean, req: Request): Promise<(PromptRouterSession & { terminalId: string }) | null> => {
    if (start) {
      const started = await deps.startAgent!(sessionId, req).catch((err: unknown) => {
        log.warn('prompt', `Starting ${sessionId.slice(0, 8)} for a held prompt failed: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      });
      if (!started) return null;
    }
    const deadline = now() + startWaitMs;
    for (;;) {
      const s = deps.getSession(sessionId);
      if (!s || s.status === SESSION_STATUS.ENDED) return null;
      if (agentReady(s)) return s;
      if (now() >= deadline) return null;
      await new Promise((r) => setTimeout(r, startPollMs));
    }
  };
  // The outcome lands seconds later; keep it on the key's record (a new object: the
  // cache holds immutable values) so the phone can ask what became of its prompt.
  const settle = (key: string, sendId: number, result: PromptResult, stoppedBy: PromptStopReason | null): void => {
    const record = answered.get(key);
    if (!record || record.sendId !== sendId) return;
    const queued = deps.untaken?.ended(key, result) ?? false;
    const retryable = !queued && !result.typed && (result.outcome === 'stopped' || result.outcome === 'failed');
    answered.set(key, {
      ...record, queued, state: result.outcome, retryable, why: result.why ?? null, stoppedBy: result.outcome === 'stopped' ? stoppedBy : null,
    });
  };
  /** The answer to a message, and with `keep` the Mac's promise that it won't get lost. */
  const accept = (p: { key: string; sessionId: string; text: string; images: readonly string[]; keep: boolean }): Accepted => {
    if (!p.keep) return { success: true, data: { accepted: true, key: p.key } };
    deps.untaken!.accepted({ key: p.key, sessionId: p.sessionId, text: p.text, images: p.images, at: now() });
    return { success: true, data: { accepted: true, key: p.key, kept: true } };
  };
  const callerName = (req: Request): string => (deps.isLocal(req) ? 'this Mac' : `device ${deps.clientIdOf(req).slice(0, 8)}`);
  // Does this key belong to the session the caller named? Either the id it was sent
  // with, or the same session after a re-key (term-* → the CLI's id).
  const belongsTo = (record: KeyRecord, sessionParam: string): boolean => {
    if (record.sessionParam === sessionParam || record.sessionId === sessionParam) return true;
    const now = deps.getSession(sessionParam);
    const then = deps.getSession(record.sessionParam);
    return !!now && !!then && now.sessionId === then.sessionId;
  };

  /**
   * A person's prompt to an agent that hasn't started: take the baton as any send does, answer 202, then start the
   * card if asked, wait for its agent and type the prompt as `now` (nothing to interrupt in a fresh agent).
   */
  const holdAndSend = (
    req: Request, res: Response, session: PromptRouterSession,
    p: { text: string; images: string[]; imagePaths: string[]; key: string; digest: string; contentDigest: string; start: boolean; keep: boolean },
  ): void => {
    const card = session.sessionId;
    if ((heldPerCard.get(card) ?? 0) >= MAX_HELD_PER_CARD) {
      refuse(res, 409, 'busy', 'Another prompt is already waiting for this agent to start; try again in a moment');
      return;
    }
    const sessionParam = str(req.params.id);
    const held = gate.claim(req, session);
    if (held) {
      sendRefusal(res, held);
      return;
    }
    const accepted = accept({ ...p, sessionId: session.sessionId });
    const sendId = ++sends;
    answered.set(p.key, {
      body: accepted, digest: p.digest, sessionParam, sessionId: session.sessionId, state: 'pending', sendId, retryable: false, stoppedBy: null, why: null,
      held: true, contentDigest: p.contentDigest, queued: false,
    });
    res.status(202).json(accepted);
    heldPerCard.set(card, (heldPerCard.get(card) ?? 0) + 1);
    const release = (): void => {
      const left = (heldPerCard.get(card) ?? 1) - 1;
      if (left > 0) heldPerCard.set(card, left);
      else heldPerCard.delete(card);
    };
    const rails = gate.railsFor(req);
    const short = session.sessionId.slice(0, 8);
    log.info('prompt', `Prompt for ${short} held until its agent starts${p.start ? ' (starting it)' : ''}, from ${callerName(req)}`);
    void (async () => {
      const ready = await awaitAgent(session.sessionId, p.start, req);
      if (!ready) {
        log.warn('prompt', `Prompt for ${short} not sent: its agent didn't start`);
        settle(p.key, sendId, { outcome: 'failed', typed: false }, null);
        return;
      }
      // Its caller may have lost the session while the agent started.
      if (rails.mayDrive?.(ready.sessionId) === false || !deps.submitter.hasRoom(ready.terminalId)) {
        settle(p.key, sendId, { outcome: 'stopped', typed: false }, null);
        return;
      }
      const result = await deps.submitter.submit({
        sessionId: ready.sessionId,
        terminalId: ready.terminalId,
        text: p.text,
        imagePaths: p.imagePaths,
        mode: 'now',
        ...railsOf(rails),
      });
      settle(p.key, sendId, result, null);
    })().catch((err: unknown) => {
      // Typed as far as anyone knows: a retry must not send it twice.
      settle(p.key, sendId, { outcome: 'failed', typed: true }, null);
      log.error('prompt', `Held prompt for ${short} failed: ${err instanceof Error ? err.message : String(err)}`);
    }).finally(release);
  };

  router.get('/sessions/:id/prompt/:key', deps.requireVisibleSession, (req: Request, res: Response) => {
    const sessionParam = str(req.params.id);
    const key = str(req.params.key);
    const record = PROMPT_KEY_RE.test(key) ? answered.get(key) : undefined;
    if (!record || !belongsTo(record, sessionParam)) {
      res.status(404).json({ success: false, error: 'No prompt with that key for this session' });
      return;
    }
    const { state, stoppedBy, why, queued } = record;
    res.json({ success: true, data: { key, state, ...(state === 'stopped' && stoppedBy ? { stoppedBy } : {}), ...(why ? { why } : {}), ...(queued ? { queued } : {}) } });
  });

  router.post('/sessions/:id/prompt', deps.requireVisibleSession, (req: Request, res: Response) => {
    const sessionParam = str(req.params.id);
    const session = deps.getSession(sessionParam);
    if (!session) {
      res.status(404).json({ success: false, error: 'Session not found' });
      return;
    }
    const parsed = promptBodySchema.safeParse(req.body);
    if (!parsed.success) {
      const error = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      res.status(400).json({ success: false, error });
      return;
    }
    const { text, images, mode, key, ifNotTaken } = parsed.data;
    const keep = ifNotTaken === 'queue' && !!deps.untaken && !gate.isCentral(req);
    if (isBarePickerCommand(text)) {
      refuse(res, 400, 'needs_argument', 'This command opens a picker; send it with its choice, like /model sonnet');
      return;
    }

    const digest = requestDigest(session.terminalId ?? '', text, images, mode);
    // A chat's message pressed again is the same message, also when a card closed meanwhile (`interrupt` → `now`) or the
    // session has another terminal: its box still held it only because the first answer got lost.
    const contentDigest = contentDigestOf(text, images, keep ? 'keep' : mode);
    const first = answered.get(key);
    const sameHeld = !!first && (first.held || first.body.data.kept === true) && first.contentDigest === contentDigest && belongsTo(first, sessionParam);
    if (first && first.digest !== digest && !sameHeld) {
      refuse(res, 409, 'key_reused', 'This request key was already used for another prompt');
      return;
    }
    // A repeat replays the first answer, unless that send ended without typing a thing.
    if (first && !first.retryable) {
      res.status(202).json(first.body);
      return;
    }

    const imagePaths = images.map((id) => deps.resolveImage(id));
    if (imagePaths.some((p) => p === null)) {
      refuse(res, 400, 'image_not_found', 'An image is no longer on the Mac; attach it again');
      return;
    }

    // A person's prompt to an agent that hasn't started is held, and the card started if it has no terminal.
    const noTerminal = !session.terminalId || !deps.terminalExists(session.terminalId);
    const canStart = noTerminal && session.status !== SESSION_STATUS.ENDED
      && (session.source === 'ssh' || !!session.startupCommand);
    const hold = !!deps.startAgent && !gate.isCentral(req) && (session.status === SESSION_STATUS.CONNECTING || canStart);
    if (hold) {
      holdAndSend(req, res, session, { text, images, imagePaths: imagePaths as string[], key, digest, contentDigest, start: canStart, keep });
      return;
    }

    const inTheWay = gate.refusal(req, session, { mode });
    const waits = keep && inTheWay?.code === 'awaiting_answer' && deps.asksInTerminal?.(session.sessionId) === true;
    const refused = (waits ? null : inTheWay) ?? gate.claim(req, session);
    if (refused) {
      sendRefusal(res, refused);
      return;
    }
    const terminalId = session.terminalId as string;

    const accepted = accept({ key, sessionId: session.sessionId, text, images, keep });
    const sendId = ++sends;
    answered.set(key, {
      body: accepted, digest, sessionParam, sessionId: session.sessionId, state: 'pending', sendId, retryable: false, stoppedBy: null, why: null,
      held: false, contentDigest, queued: false,
    });
    res.status(202).json(accepted);
    if (waits) {
      settle(key, sendId, { outcome: 'stopped', typed: false, why: 'question' }, null);
      return;
    }
    const rails = gate.railsFor(req);
    // Its own Esc's cancel stamp lands after this: it is the central's, not the person's.
    if (gate.isCentral(req) && mode === 'interrupt') noteCentralEsc(session.sessionId, terminalId);

    log.info('prompt', `Prompt for ${session.sessionId.slice(0, 8)} accepted (${mode}, ${imagePaths.length} image(s)) from ${callerName(req)}`);
    deps.submitter.submit({
      sessionId: session.sessionId,
      terminalId,
      text,
      imagePaths: imagePaths as string[],
      mode,
      ...railsOf(rails),
    }).then((result) => settle(key, sendId, result, rails.stoppedBy())).catch((err: unknown) => {
      settle(key, sendId, { outcome: 'failed', typed: true }, null);
      log.error('prompt', `Prompt for ${session.sessionId.slice(0, 8)} failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  });

  return router;
}
