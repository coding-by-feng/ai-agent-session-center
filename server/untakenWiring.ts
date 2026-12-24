// untakenWiring.ts — the messages a chat sent and the agent didn't take (untakenPrompts.ts), on the live server.

import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { QueueImageAttachment } from '../src/types/queue.js';
import { asksInTerminal } from '../src/lib/terminalQuestion.js';
import { SESSION_STATUS, WS_TYPES } from './constants.js';
import * as db from './db.js';
import { onEveryHook } from './hookSignals.js';
import { resolveQueueImage } from './queueImages.js';
import { serverQueueSender } from './queueItemSend.js';
import { getSession, resolveSessionId } from './sessionStore.js';
import { createUntakenPrompts, sqliteSentMessageStore, type SentMessageStore, type UntakenPrompts } from './untakenPrompts.js';
import { broadcast } from './wsManager.js';

/** An uploaded photo as the queue keeps one, or null once its file is gone. */
function readImage(id: string): QueueImageAttachment | null {
  const path = resolveQueueImage(id);
  if (!path) return null;
  try {
    const type = extname(path).slice(1).toLowerCase();
    return { name: id, dataUrl: `data:image/${type === 'jpg' ? 'jpeg' : type === 'svg' ? 'svg+xml' : type};base64,${readFileSync(path).toString('base64')}` };
  } catch {
    return null;
  }
}

function isAsked(sessionId: string): boolean {
  const session = getSession(sessionId);
  if (!session) return false;
  return session.status === SESSION_STATUS.APPROVAL || session.status === SESSION_STATUS.INPUT || asksInTerminal(session);
}

let shared: UntakenPrompts | null = null;
let store: SentMessageStore | null = null;

/** The server's one book of sent messages. The first call puts what a restart cut off into the queues. */
export function serverUntakenPrompts(): UntakenPrompts {
  if (shared) return shared;
  const book = createUntakenPrompts({
    store: () => (store ??= sqliteSentMessageStore(db.dbHandle())),
    resolveSessionId,
    readQueue: (sessionId) => db.getSessionQueue(sessionId),
    writeQueue: (sessionId, items, automation) => db.upsertSessionQueue(sessionId, items, automation),
    tellQueue: (sessionId, row) => broadcast({
      type: WS_TYPES.QUEUE_UPDATE, sessionId, items: row.items, automation: row.automation, updatedAt: row.updatedAt, originClientId: null,
    }),
    readImage,
    isAsked,
    sendItem: async (sessionId, itemId) => {
      const terminalId = getSession(sessionId)?.terminalId;
      const sender = serverQueueSender();
      return terminalId && sender ? sender.send({ sessionId, terminalId, itemId, enter: true, behind: 'seen' }) : { state: 'gone' };
    },
  });
  shared = book;
  onEveryHook((signal, prompt) => {
    // The agent may take a prompt long after the Mac stopped waiting for it: one it kept behind a question.
    if (signal.event === 'UserPromptSubmit' && prompt) serverQueueSender()?.takenAfterAll(signal.sessionId, prompt);
    book.look(signal.sessionId);
  });
  book.sweep();
  return book;
}
