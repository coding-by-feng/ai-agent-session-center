/**
 * `aasc send` and `aasc queue` (plan §9.8). "Send" has two meanings in AASC, so `aasc` has
 * two commands:
 *
 *   send   sends the prompt now: POST /api/sessions/:id/prompt. The server types it, presses
 *          Enter and sees whether the agent took it (server/promptSubmit.ts); `aasc` asks what
 *          became of it and says that. It used to type the text itself and call it sent.
 *   queue  adds a paused item: POST /api/sessions/:id/queue/items. It sends from a
 *          dashboard that runs the queue.
 */
import { randomUUID } from 'crypto';
import { isAskingStatus, isSendableStatus } from '../../src/lib/sendableStatus.js';
import { serverCode, serverError, type ApiAnswer, type Requester } from './http.js';
import { CliError, EXIT } from './exitCodes.js';
import { cleanText } from './sanitize.js';

/** How often `aasc` asks what became of a prompt, and for how long. The server can hold one behind another for 90 s, then repeats its Enter for a minute. */
export const ASK_EVERY_MS = 1_000;
export const ASK_FOR_MS = 3 * 60_000;
/** A send that takes longer than this says that it is still waiting. */
const SAY_WAITING_MS = 5_000;

export interface SendDeps {
  request: Requester;
  sleep(ms: number): Promise<void>;
  /** Ask a y/N question; true only on an explicit yes. */
  confirm(question: string): Promise<boolean>;
  out(line: string): void;
}

export interface SendTarget {
  /** How the user named it, e.g. `vps:2`: used in messages. */
  ref: string;
  session: { sessionId: string; status: string; terminalId?: string | null };
}

interface Verdict {
  code: number;
  message: string;
}

const no = (message: string): Verdict => ({ code: EXIT.USAGE, message });
const askingWords = (ref: string): string => `Not sent: ${ref} is asking you something. Answer it first:  aasc attach ${ref}`;

/** The prompt route's own refusals (server/promptGate.ts). */
const NOT_SENT: ReadonlyMap<string | null, (ref: string) => string> = new Map([
  ['awaiting_answer', askingWords],
  ['AGENT_NOT_RUNNING', (ref) => `Not sent: no agent is running in ${ref}.`],
  ['agent_not_ready', (ref) => `Not sent: the agent in ${ref} is still starting. Try again in a moment.`],
  ['busy', (ref) => `Not sent: another prompt is still being typed into ${ref}. Try again in a moment.`],
  ['needs_argument', () => 'Not sent: this command opens a menu. Send it with its choice, like /model sonnet.'],
]);

/** An exit code and a sentence for a refused call. */
function refusal(a: ApiAnswer, target: SendTarget): Verdict {
  const said = serverError(a.data);
  const words = NOT_SENT.get(serverCode(a.data));
  if (words) return no(words(target.ref));
  if (a.status === 404) return { code: EXIT.NOT_FOUND, message: `${target.ref} isn’t there any more, or isn’t shared with this computer.` };
  if (a.status === 401) return { code: EXIT.NOT_SIGNED_IN, message: `${target.ref}: the server didn’t accept this computer’s sign-in.` };
  return no(`${target.ref}: the server refused (${a.status})${said ? `: ${said}` : '.'}`);
}

/** What became of an accepted prompt (server/promptSubmit.ts `PromptOutcome`, and why when its terminal showed it). */
function ending(ref: string, state: string, why: unknown): Verdict {
  if (state === 'submitted' || state === 'unconfirmed') return { code: EXIT.OK, message: `✓ sent to ${ref}` };
  if (state === 'unknown-command') return no(`Not sent: ${ref} has no such command or skill.`);
  if (why === 'question') return no(askingWords(ref));
  if (state === 'gave-up' || why === 'in-box') return no(`Typed, but ${ref} hasn’t taken it. Look at it:  aasc attach ${ref}`);
  if (state === 'failed' || why === 'no-agent') return no(`Not sent: no agent is running in ${ref}.`);
  return no(`Not sent: ${ref} changed before it could be typed (a question, a stop or another device).`);
}

/** Ask until the server says how it ended. */
async function awaitEnding(deps: SendDeps, ref: string, path: string): Promise<Verdict> {
  const unsure = (what: string): Verdict => no(`${what} Look at ${ref} before you send it again.`);
  for (let waited = 0; waited <= ASK_FOR_MS; waited += ASK_EVERY_MS) {
    // A lost answer is only one look missed.
    const a = await deps.request('GET', path).catch(() => null);
    if (a?.status === 404) return unsure('The server lost track of the prompt (did AASC restart?).');
    const { state, why } = (a?.data as { data?: { state?: unknown; why?: unknown } } | null)?.data ?? {};
    if (a?.status === 200 && typeof state === 'string' && state !== 'pending') return ending(ref, state, why);
    if (waited === SAY_WAITING_MS) deps.out(`Waiting for the agent in ${ref} to take it…`);
    await deps.sleep(ASK_EVERY_MS);
  }
  return unsure('No word from the agent yet.');
}

export async function sendNow(deps: SendDeps, target: SendTarget, text: string, opts: { force: boolean }): Promise<number> {
  const { ref, session } = target;
  const said = (v: Verdict): number => {
    deps.out(v.message);
    return v.code;
  };
  if (!text) return said(no('Nothing to send. Usage: aasc send <session> "text"'));
  if (!session.terminalId) return said({ code: EXIT.NOT_FOUND, message: `${ref} has no terminal to type into.` });
  if (isAskingStatus(session.status)) return said(no(askingWords(ref)));
  if (!opts.force && !isSendableStatus(session.status)) {
    const yes = await deps.confirm(`${ref} is ${cleanText(session.status)}. Send anyway?`);
    if (!yes) return said(no(`Not sent: ${ref} is ${cleanText(session.status)}. (--force sends without asking.)`));
  }
  const path = `/api/sessions/${encodeURIComponent(session.sessionId)}/prompt`;
  const key = `aasc-${randomUUID()}`;
  // A second try with the same key is safe: the server sends it once.
  const post = () => deps.request('POST', path, { text, mode: 'now', key });
  const posted = await post().catch(post).catch(() => {
    throw new CliError(EXIT.UNREACHABLE, `No answer from the server, so it may have the prompt. Look at ${ref} before you send it again.`);
  });
  if (posted.status !== 202) return said(refusal(posted, target));
  return said(await awaitEnding(deps, ref, `${path}/${key}`));
}

export async function queuePrompt(deps: Pick<SendDeps, 'request' | 'out'>, target: SendTarget, text: string): Promise<number> {
  if (!text) {
    deps.out('Nothing to queue. Usage: aasc queue <session> "text"');
    return EXIT.USAGE;
  }
  const a = await deps.request('POST', `/api/sessions/${encodeURIComponent(target.session.sessionId)}/queue/items`, { text });
  if (a.status !== 200) {
    const r = refusal(a, target);
    deps.out(r.message);
    return r.code;
  }
  deps.out(`✓ queued (paused) on ${target.ref}. It sends from a dashboard that runs the queue.`);
  return EXIT.OK;
}
