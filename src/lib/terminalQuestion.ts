/**
 * terminalQuestion.ts — a question the agent's terminal shows and no hook reported (`session.terminalQuestion`, Dec 24
 * 2026; read off the screen by server/terminalQuestionWiring.ts). Shared by the server and every window.
 */
import type { Session } from '../types/session.js';

/** One of its answers can be picked: it is a question, not a panel somebody left open. */
export function asksInTerminal(session: Pick<Session, 'terminalQuestion'>): boolean {
  return (session.terminalQuestion?.options.length ?? 0) > 0;
}
