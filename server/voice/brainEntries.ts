// brainEntries.ts — what a session said, for the call to find the answer to its question in (brain.ts `replyAfter`).
//
// Claude Code and Codex write a transcript AASC reads. OpenCode, which can be the Voice central too (Dec 17 2026), and
// an agent on another machine do not: their Stop hook brings the answer, and the card keeps it (`responseLog`, up to
// 2,000 characters each; a spoken answer is a few sentences). Those are put in order with the prompts, so the same
// "the last text after my question" rule finds the answer, and never an earlier one.

import type { Session } from '../../src/types/session.js';
import { locateTranscript } from '../chat/transcriptLocator.js';
import { readClaudeChatPage } from '../chat/claudeTranscript.js';
import { readCodexChatPage } from '../chat/codexTranscript.js';
import { ASSISTANT_TEXT_CAP_MAX } from '../chat/chatEntries.js';
import type { BrainEntry } from './brain.js';

/** The card's own prompts and answers, oldest first; a prompt stands before an answer of the same moment. */
export function entriesFromLogs(session: Pick<Session, 'promptHistory' | 'responseLog'>): BrainEntry[] {
  return [
    ...(session.promptHistory ?? []).map((p) => ({ kind: 'user', text: p.text, at: p.timestamp })),
    ...(session.responseLog ?? []).map((r) => ({ kind: 'assistant', text: r.text, at: r.timestamp })),
  ]
    .sort((a, b) => a.at - b.at) // stable: prompts were listed first
    .map(({ kind, text }) => ({ kind, text }));
}

/** A session's entries, newest last: from its transcript (the same readers as the phone Chat), else its own logs. */
export async function readBrainEntries(session: Session): Promise<readonly BrainEntry[]> {
  const location = await locateTranscript(session);
  if (!location) return entriesFromLogs(session);
  const read = location.cli === 'codex' ? readCodexChatPage : readClaudeChatPage;
  const page = await read(location.path, { assistantCap: ASSISTANT_TEXT_CAP_MAX });
  return page.entries;
}
