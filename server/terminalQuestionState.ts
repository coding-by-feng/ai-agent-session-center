/**
 * @module terminalQuestionState
 * What a question read off an agent's terminal does to its card (Dec 24 2026). Pure rules; terminalQuestionWiring.ts
 * runs the watch, sessionStore.ts applies them.
 */
import type { PendingRequest, Session, TerminalQuestion } from '../src/types/session.js';
import { ANIMATION_STATE, EVENT_TYPES, SESSION_STATUS } from './constants.js';
import type { ScreenQuestion } from './screenQuestion.js';

type QuestionSession = Pick<Session, 'status' | 'approvalSource' | 'terminalQuestion' | 'pendingRequest' | 'asleepAt'>;

/** After one of these the agent is past whatever its screen showed, or its hooks say what it asks. */
const PAST_IT: ReadonlySet<string> = new Set([
  EVENT_TYPES.SESSION_START, EVENT_TYPES.USER_PROMPT_SUBMIT, EVENT_TYPES.PRE_TOOL_USE, EVENT_TYPES.POST_TOOL_USE,
  EVENT_TYPES.POST_TOOL_USE_FAILURE, EVENT_TYPES.PERMISSION_REQUEST, EVENT_TYPES.STOP, EVENT_TYPES.SESSION_END,
]);

export function endsTerminalQuestion(event: string): boolean {
  return PAST_IT.has(event);
}

/** Can the card's own buttons answer what the hooks reported? Then the screen has nothing to add. */
function answerableByRequest(request: PendingRequest | null | undefined): boolean {
  if (!request || request.ambiguous || request.kind === 'plan') return false;
  if (request.source !== 'permission_request' && request.source !== 'pre_tool_use') return false;
  return request.kind === 'permission' || !!request.options?.length || !!request.questions?.length;
}

/** Is the card at `input` only because its terminal shows a question? */
export function raisedByScreen(s: Pick<Session, 'status' | 'approvalSource' | 'terminalQuestion'>): boolean {
  return s.approvalSource === 'screen' && s.status === SESSION_STATUS.INPUT && !!s.terminalQuestion;
}

/** Would a question on this card's screen be news? Never while the agent works: its hooks speak then. */
export function mayAskOnScreen(s: QuestionSession): boolean {
  if (s.asleepAt) return false;
  switch (s.status) {
    case SESSION_STATUS.CONNECTING:
    case SESSION_STATUS.IDLE:
    case SESSION_STATUS.WAITING:
      return true;
    case SESSION_STATUS.APPROVAL:
    case SESSION_STATUS.INPUT:
      return !answerableByRequest(s.pendingRequest);
    default:
      return false;
  }
}

/**
 * The card with this question on it. `alert`: nobody is at that terminal, so it counts as the agent waiting for an
 * answer and alerts like any other question. A panel with nothing to pick never does, and a starting card keeps saying so.
 */
export function questionPatch(s: QuestionSession, question: ScreenQuestion, alert: boolean, now: number): Partial<Session> {
  const { id, title, detail, options, canClose } = question;
  const terminalQuestion: TerminalQuestion = { id, title, ...(detail ? { detail } : {}), options, canClose, raisedAt: now };
  const atRest = s.status === SESSION_STATUS.IDLE || s.status === SESSION_STATUS.WAITING;
  if (raisedByScreen(s)) {
    // Another question took the first one's place; a panel after it asks nothing.
    return options.length > 0 ? { terminalQuestion, waitingDetail: title } : { ...withoutQuestion(s), terminalQuestion };
  }
  if (!alert || !atRest || options.length < 2) return { terminalQuestion };
  return {
    terminalQuestion,
    status: SESSION_STATUS.INPUT as Session['status'],
    animationState: ANIMATION_STATE.WAITING as Session['animationState'],
    approvalSource: 'screen',
    waitingDetail: title,
  };
}

/**
 * The card once the question is gone: back at rest when only the question had made it wait. `idle`, never `waiting`:
 * that one says a turn just finished, and every device would announce it.
 */
export function withoutQuestion(s: Pick<Session, 'status' | 'approvalSource' | 'terminalQuestion'>): Partial<Session> {
  if (!raisedByScreen(s)) return { terminalQuestion: null };
  return {
    terminalQuestion: null,
    status: SESSION_STATUS.IDLE as Session['status'],
    animationState: ANIMATION_STATE.IDLE as Session['animationState'],
    approvalSource: null,
    waitingDetail: null,
  };
}
