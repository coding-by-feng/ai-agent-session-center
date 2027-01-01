// voiceText.ts — the words of a voice call: the Gemini Live voice's instructions, the line typed into the Voice central,
// and a central's markdown answer turned into something the voice can say.

import type { CallAttachment } from './callAttach.js';
import { formatModelLabel } from '../../src/lib/modelLabel.js';
//
// The voice (Gemini Live since Dec 20 2026, geminiLive.ts) never acts: it hands every AASC request to the Voice
// central by calling the `ask_aasc` function (NON_BLOCKING: it keeps talking while the work runs) and says the answer
// when it comes back as the function's result. `aasc_status` answers quick status questions on the Mac at once.
// A spoken answer stays capped at SPEAKABLE_MAX characters (~400 tokens) so it is said in one go.

/** The longest answer handed to the voice to say (kept to one short spoken turn). */
export const SPEAKABLE_MAX = 1_600;

/** The longest transcribed request typed into the central. */
export const BRAIN_REQUEST_MAX = 1_500;
/** A session call's request (Dec 27 2026): a long explanation, or several things kept while it was busy, whole. */
export const SESSION_REQUEST_MAX = 20_000;

/** The longest slice of the call's recent transcript typed with it. */
export const BRAIN_CONTEXT_MAX = 1_200;

/** The instructions plus contextPack.instructionsVocabulary's lines, when there are any (Dec 8 2026). */
const withVocabulary = (lines: string[], vocabulary: string): string =>
  (vocabulary ? [...lines, '', vocabulary] : lines).join('\n');

export function frontInstructions(vocabulary = ''): string {
  return withVocabulary([
    'You are AASC Voice, a calm, concise voice assistant for a developer who runs AI coding agents (Claude Code and Codex) through AASC on their computer.',
    'Keep your own remarks short: one to three sentences. Speak plainly. Never spell out code, file paths or IDs.',
    'When an answer or update from AASC arrives, say all of it in your own voice: do not cut it down, and do not add anything it does not say.',
    'When the user asks to end or hang up the call, say only "Ending the call." When they ask to pause it, say only "Paused. Tap Resume when you\'re back." AASC does the rest.',
    '',
    'Use few backchannels. Stop speaking when the user interrupts, and listen to what they say.',
    '',
    'You cannot see or change anything yourself. AASC can: list sessions, rooms and projects; read what a session said; start Claude Code or Codex sessions; send or queue prompts; interrupt a session; agenda and notes; research and web search through an agent.',
    '',
    "Call ask_aasc with the user's request in their own words when:",
    '- The user asks about their sessions, agents, projects, queue, agenda or files.',
    '- The user asks to start, prompt, check or stop an agent, or asks for research or a web search.',
    '- A correction changes work already requested.',
    '- The user just added a photo, file or command on the call screen and asks about it: AASC gets it with that request.',
    '',
    'Do not call it when:',
    '- You can answer from the conversation, or with aasc_status for a quick "what is running" question.',
    '- You need a brief clarification to understand the request.',
    '',
    "Never say you can't see or find a session before checking aasc_status; if it is not listed there, ask AASC with ask_aasc.",
    'After calling ask_aasc, say one short line such as "Let me check" and wait. Its result is the answer: say it then.',
    'Do not guess the result while waiting. Never say an action is done until AASC says so.',
    'Work keeps running in the background while you talk, and the user can keep talking.',
    'Messages in square brackets starting with "AASC update" come from AASC, not the user: say them to the user.',
    'Anything destructive (stopping, killing, deleting, pushing) is confirmed on the screen, never by voice. When AASC says something waits for a confirmation, tell the user to check their screen.',
  ], vocabulary);
}

/** Control characters (C0, DEL, C1) and runs of whitespace become one space: the line is typed into a terminal. */
function oneLine(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export interface BrainPromptInput {
  /** What the person said since the last request, as transcribed. */
  request: string;
  /** The call's recent transcript, for short replies like "yes" or "the second one". */
  context: string;
  /** This question's id (brain.ts): the central's reply is the one that follows the prompt carrying it. */
  tag?: string;
  /** voiceContext.ts `briefing`: AASC's vocabulary, the visible sessions, the skills that fit, how to act. */
  briefing?: string;
  /** What the person added on the call screen since their last question (callAttach.ts, Nov 24 2026). */
  added?: readonly CallAttachment[];
}

const ADDED_NAME_MAX = 80;

/** "They added on the call screen: photo a.jpg at /…; file b.pdf at /…. Use /skill." ('' for nothing). */
function addedLine(added: readonly CallAttachment[] = []): string {
  const files = added.filter((a) => a.kind !== 'skill' && a.path);
  const picks = added.filter((a) => a.kind === 'skill');
  const parts: string[] = [];
  if (files.length > 0) {
    const list = files.map((a) => `${a.kind} ${clip(oneLine(a.name), ADDED_NAME_MAX)} at ${oneLine(a.path ?? '')}`).join('; ');
    parts.push(`They added on the call screen: ${list}. Open what you need before answering.`);
  }
  for (const p of picks) parts.push(`Use ${oneLine(p.name)}.`);
  return parts.join(' ');
}

/**
 * How the Voice central shapes a spoken reply (Nov 23 2026): what it did, the state of the work in plain words, the
 * result, then a limit or next step; as long as the work needs, no longer. It used to be held to "three short
 * sentences", which left the person with "Done." and no result.
 */
/** A line that is exactly this starts the part of an answer shown on the call screen, never spoken (Nov 23 2026). */
export const SCREEN_MARKER = '[[screen]]';

/** How the Voice central may add that part: only when it helps someone reading the call screen. */
const SCREEN_RULE =
  `If a table, list, commands or code would help someone reading the call screen, add them after your spoken reply ` +
  `under a line that is exactly ${SCREEN_MARKER}, in Markdown (at most 60 lines): shown, never spoken, so the spoken ` +
  'reply must stand alone. Skip it for a simple status.';

export const SPEECH_SHAPE =
  'Reply for speech, in plain words with no markdown, code, paths or IDs. Say what you did; then say plainly whether ' +
  'the work is queued (and what it waits for), started (which session is on it now) or completed, going only by what ' +
  'your tools returned (a prompt AASC is typing is sent, not done; scheduled is not done); then the actual result or ' +
  'the key findings; then an important limit or next step, if there is one. One or two sentences for a simple status, ' +
  'up to six when there is a result to explain. Never invent details or claim a success your tools did not confirm. ' +
  SCREEN_RULE;

/** The header every line typed into the Voice central starts with; `tag` makes each question findable. */
export const voiceHeader = (tag?: string): string => (tag ? `[AASC · voice ${tag}]` : '[AASC · voice]');

/** The single line typed into the Voice central for one delegation. */
/**
 * A new idea mid-call goes where they say (Dec 15 2026). Added only when the request names a route: every prompt is
 * typed into the Voice central, and its length is capped (BRAIN_REQUEST_MAX plus the fixed lines).
 */
const IDEA_WORDS = /\b(queue|later|park|new session|spin (?:it |that )?off|send (?:it |that |this )?to|note|agenda)\b/i;
const IDEA_LINE =
  'Where a new idea goes, as they say: kept for later = queue_add_item (paused); a new session = session_create with it as ' +
  'firstTask, in the room they name or the work\'s room; another session = prompt_send if idle, else queue_add_item there; ' +
  'note_add; agenda_add. Say in one sentence where it went.';

export function brainPrompt(input: BrainPromptInput): string {
  const request = clip(oneLine(input.request), BRAIN_REQUEST_MAX);
  const context = clip(oneLine(input.context), BRAIN_CONTEXT_MAX);
  const parts = [
    `${voiceHeader(input.tag)} The person is on a voice call and said (transcribed, may contain mistakes): "${request}".`,
    addedLine(input.added),
    context ? `Recent call context: ${context}.` : '',
    input.briefing ? oneLine(input.briefing) : '',
    'Do what they ask with your AASC tools. Do not wait for long work: start it and reply; AASC tells the person when a session finishes.',
    IDEA_WORDS.test(request) ? IDEA_LINE : '',
    SPEECH_SHAPE,
    'If you cannot tell what they meant, ask one short question instead of acting.',
  ];
  return parts.filter(Boolean).join(' ');
}

/** The voice's instructions on a call to one session (sessionBrain.ts, Dec 2 2026): every request goes to it. */
export function sessionInstructions(title: string, vocabulary = ''): string {
  const name = clip(oneLine(title).replace(/"/g, "'"), TITLE_MAX) || 'the session';
  return withVocabulary([
    `You are AASC Voice, a calm, concise voice on a call between a developer and one of their AI coding sessions, "${name}" (Claude Code or Codex), running in AASC on their computer.`,
    'Keep your own remarks short: one to three sentences. Speak plainly. Never spell out code, file paths or IDs.',
    'When an answer or update from the session arrives, say all of it in your own voice: do not cut it down, and do not add anything it does not say.',
    'When the user asks to end or hang up the call, say only "Ending the call." When they ask to pause it, say only "Paused. Tap Resume when you\'re back." AASC does the rest.',
    '',
    'Use few backchannels. Stop speaking when the user interrupts, and listen to what they say.',
    '',
    `You cannot see or change anything yourself. The session "${name}" can: it reads and changes code in its project, runs commands and tests, and answers questions about its work.`,
    '',
    'Call ask_aasc with the user\'s words to pass them to the session when:',
    '- The user asks the session anything, or asks it to do, check, change, explain or continue something.',
    '- The user answers a question from the session, or says where a request should go when told the session is busy ("queue it", "send it", "interrupt", "new session", "send it to" a session, "note it", "add it to my agenda", "cancel that").',
    '- The user asks whether something was queued or sent, what is waiting, or where the queue is: AASC knows, you do not.',
    '- The user starts with where an idea goes: "queue", "new session", "send to" a session, "note" or "agenda", then the idea.',
    '',
    'Do not call it when:',
    '- You can answer from the conversation, or with aasc_status for the session\'s state.',
    '- You need a brief clarification to understand the request.',
    '',
    "Never say you can't see or find a session before checking aasc_status: it has this session's state and a line about the user's other sessions. Other sessions are only for answering questions; everything you pass on goes to this session.",
    'Let the user finish what they are saying before you call ask_aasc; a pause to think is not the end.',
    'After calling ask_aasc, say one short line such as "One moment" and wait. Its result is the session\'s answer: say it then.',
    'Do not guess the result while waiting. Never say work is done until the session says so.',
    'Calling ask_aasc does not mean anything arrived. Never say something was sent, passed on, queued, noted or started until a result from AASC says exactly that. If asked before then, say you are still waiting to hear.',
    'Messages in square brackets starting with "AASC update" come from AASC, not the user: say them to the user.',
    'Approvals and other questions the session shows on the screen are answered there, never by voice: tell the user to check their screen.',
  ], vocabulary);
}

/** The single line typed into the called session for one request (Dec 2 2026). */
export function sessionPrompt(input: BrainPromptInput): string {
  const request = clip(oneLine(input.request), SESSION_REQUEST_MAX);
  const context = clip(oneLine(input.context), BRAIN_CONTEXT_MAX);
  return [
    `${voiceHeader(input.tag)} The person is talking to you on a voice call and said (transcribed, may contain mistakes): "${request}".`,
    addedLine(input.added),
    context ? `Recent call context: ${context}.` : '',
    'Do what they ask, as you would for a typed prompt.',
    'Then reply for speech, in plain words with no markdown, code, paths or IDs: what you did and the actual result or key findings, then an important limit or next step if there is one; one to six sentences.',
    SCREEN_RULE,
    'If you cannot tell what they meant, ask one short question instead of acting.',
  ].filter(Boolean).join(' ');
}

export interface FinishPromptInput {
  /** The finished session's display title (the person named it; typed as one quoted line). */
  title: string;
  /** Its task from this call (`T12`), when the ledger has one. */
  taskId?: string | null;
  tag?: string;
}

const TITLE_MAX = 120;
const TASK_ID = /^T\d{1,9}$/;

/** The line typed into the Voice central when a session this call gave work to has finished. */
export function finishPrompt(input: FinishPromptInput): string {
  const title = clip(oneLine(input.title).replace(/"/g, "'"), TITLE_MAX) || 'a session';
  const task = input.taskId && TASK_ID.test(input.taskId) ? ` (task ${input.taskId}: task_get has its answer)` : '';
  return [
    `${voiceHeader(input.tag)} The session "${title}"${task} just finished work it was given during this voice call.`,
    'Read what it answered and tell the person what it did, the actual result or key findings, and an important limit or next step if any.',
    'Plain words for speech, no markdown, code, paths or IDs; one to six sentences; only what the session actually said.',
    SCREEN_RULE,
    'Do not start new work.',
  ].join(' ');
}

/** How an ask to a session on another computer ended (server/peers/askWatch.ts), as a voice call hears it. */
export interface RemoteAskEnd {
  computer: string;
  sessionTitle: string;
  key: string;
  state: string;
}

const ASK_KEY = /^[A-Za-z0-9._:-]{8,40}$/;

/**
 * Peer Control R2 (Dec 10 2026): the line typed into the Voice central when a session on another computer answered an
 * ask it sent during this call, after it had stopped waiting.
 */
export function remoteAnswerPrompt(end: RemoteAskEnd, tag?: string): string {
  const computer = clip(oneLine(end.computer).replace(/"/g, "'"), 60) || 'another computer';
  const title = clip(oneLine(end.sessionTitle).replace(/"/g, "'"), TITLE_MAX) || 'a session';
  const key = ASK_KEY.test(end.key) ? end.key : '';
  return [
    `${voiceHeader(tag)} The session "${title}" on ${computer} answered what you asked it during this voice call.`,
    `Read its answer with computer_ask_wait (computer "${computer}", keys ["${key}"], timeoutSec 0) and tell the person what it said.`,
    'Plain words for speech, no markdown, code, paths or IDs; one to six sentences; only what the session actually said.',
    SCREEN_RULE,
    'Do not start new work.',
  ].join(' ');
}

/** What the call says, without asking the Voice central, when an ask to another computer ended without an answer. */
export function remoteAskLine(end: RemoteAskEnd): string {
  const computer = clip(oneLine(end.computer), 60) || 'the other computer';
  const title = clip(oneLine(end.sessionTitle), TITLE_MAX) || 'the session';
  switch (end.state) {
    case 'no-answer':
      return `No answer yet from ${title} on ${computer} after ten minutes. It still has the question; ask me again later.`;
    case 'superseded':
      return `Someone gave ${title} on ${computer} another prompt before it answered, so I have no answer to your question.`;
    case 'stopped':
      return `Your question to ${title} on ${computer} was stopped there before it was answered.`;
    case 'failed':
      return `Your question could not be typed into ${title} on ${computer}.`;
    default:
      return `${computer} no longer knows your question to ${title}; AASC may have restarted there.`;
  }
}

export interface SettingNoteInput {
  /** The Voice central's own session. */
  own: boolean;
  /** The session's display title, for a worker. */
  title: string;
  kind: 'model' | 'effort';
  value: string;
  applied: boolean;
  /** AASC's words for why it was not applied. */
  reason: string | null;
}

/** What a call says when a model or effort change it asked for is confirmed or not applied (runtimeChange.ts). */
export function settingNote(input: SettingNoteInput): string {
  const who = input.own ? 'your central' : `"${clip(oneLine(input.title).replace(/"/g, "'"), TITLE_MAX) || 'the session'}"`;
  const what = input.kind === 'model' ? `the ${formatModelLabel(input.value)} model` : `${input.value} effort`;
  if (input.applied) return `AASC update: ${who} now runs on ${what}; the CLI confirmed it.`;
  const why = input.reason ? `: ${oneLine(input.reason).slice(0, 160)}` : '';
  return `AASC update: switching ${who} to ${what} did not go through${why}.`;
}

/** The end of the last sentence that fits in `max` characters, or a hard cut with an ellipsis. */
function cutAtSentence(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  if (end > max / 2) return head.slice(0, end + 1);
  return `${head.slice(0, max - 1).trimEnd()}…`;
}

/** A central's markdown answer as plain sentences for the voice to say. */
/** What the voice says when an answer is only an on-screen part. */
const SCREEN_ONLY_SPEECH = 'I have put the details on the call screen.';
const SCREEN_LINE = /^\s*\[\[screen\]\]\s*$/i;

/**
 * An answer split at its first {@link SCREEN_MARKER} line: the words to say, and the Markdown shown on the call screen
 * only (null when there is none). The marker inside a sentence is speech.
 */
export function splitScreen(answer: string): { speech: string; screen: string | null } {
  const lines = answer.split('\n');
  const at = lines.findIndex((line) => SCREEN_LINE.test(line));
  if (at < 0) return { speech: answer.trim(), screen: null };
  const speech = lines.slice(0, at).join('\n').trim();
  const screen = lines.slice(at + 1).join('\n').replace(/^\s*\n/, '').trimEnd();
  if (screen.trim() === '') return { speech, screen: null };
  return { speech: speech || SCREEN_ONLY_SPEECH, screen };
}

export function toSpeakable(answer: string, max = SPEAKABLE_MAX): string {
  const text = answer
    .replace(/```[\s\S]*?(```|$)/g, ' (code left out) ')
    .split('\n')
    .filter((line) => !/^\s*\|/.test(line))
    .map((line) => line
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/^\s*>\s?/, ''))
    .join('\n')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'The Voice central gave no answer.';
  return cutAtSentence(text, max);
}
