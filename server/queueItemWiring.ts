// queueItemWiring.ts — the queue's sender (queueItemSend.ts) on the live server: the stored queues, the one prompt
// sender, the photo folder, and the messages that keep every window and phone up to date.

import type { Router } from 'express';
import { requireVisibleSession } from './apiRouter.js';
import { WS_TYPES } from './constants.js';
import * as db from './db.js';
import { createServerPromptSubmitter, serverPromptGate } from './promptWiring.js';
import { QUEUE_IMAGES_DIR, saveQueueImages } from './queueImages.js';
import { createQueueItemRouter } from './queueItemRouter.js';
import { createQueueItemSender, setServerQueueSender, type QueueItemSender } from './queueItemSend.js';
import { sqliteQueueSentStore, type QueueSentStore } from './queueSent.js';
import { resolveSessionId } from './sessionStore.js';
import { appendQueueSent } from '../src/lib/queueSentLog.js';
import { broadcast } from './wsManager.js';

let sentStore: QueueSentStore | null = null;

/** The CONVERSATION tab's QUEUE badge: keep the record and tell every window (as POST …/queue/sent does). */
function recordSent(sessionId: string, text: string, sentAt: number): void {
  const [record] = appendQueueSent([], { text, sentAt });
  if (!record) return;
  (sentStore ??= sqliteQueueSentStore(db.dbHandle())).add({ sessionId, ...record });
  broadcast({ type: WS_TYPES.QUEUE_SENT, sessionId, ...record });
}

function createServerQueueItemSender(): QueueItemSender {
  return createQueueItemSender({
    readQueue: (sessionId) => db.getSessionQueue(sessionId),
    writeQueue: (sessionId, items, automation) => db.upsertSessionQueue(sessionId, items, automation),
    resolveSessionId,
    saveImages: (images) => saveQueueImages(images, QUEUE_IMAGES_DIR),
    submitter: createServerPromptSubmitter(),
    recordSent,
    tellItem: (change) => broadcast({ type: WS_TYPES.QUEUE_ITEM, ...change }),
    // No window's own echo: every one of them applies it.
    tellQueue: (sessionId, row) => broadcast({
      type: WS_TYPES.QUEUE_UPDATE, sessionId, items: row.items, automation: row.automation, updatedAt: row.updatedAt, originClientId: null,
    }),
  });
}

/** The route, and the sender behind it, which the queue's other writers ask from here on (`serverQueueSender`). */
export function createServerQueueItemRouter(): Router {
  const sender = createServerQueueItemSender();
  setServerQueueSender(sender);
  // Prompts a restart cut off: nobody can say whether the agent took them.
  sender.sweep(db.getQueuesBeingSent());
  return createQueueItemRouter({ ...serverPromptGate(), requireVisibleSession, sender });
}
