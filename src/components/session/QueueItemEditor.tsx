/**
 * QueueItemEditor — the edit form of one queued prompt: the queue panel's and the phone's Queue tab's (Dec 24 2026).
 *
 * It stays open with what was typed in it, whatever happens to its prompt meanwhile. The agent may take the prompt: then
 * the form says so, and Save adds a new one. Its session may get another id (/clear): then the form follows.
 */
import { LEFT_QUEUE_WORDS, itemNow, saveQueueEdit } from '@/lib/queueEdit';
import { DEFAULT_AUTOMATION, queueIdNow, useQueueStore, type QueueItem } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import QueueItemEditModal from './QueueItemEditModal';

/** The prompt a form was opened on, as it stood then, and the session whose queue it was in. */
export interface OpenQueueEdit {
  sessionId: string;
  item: QueueItem;
}

export default function QueueItemEditor({ sessionId, item, onClose }: OpenQueueEdit & { onClose: () => void }) {
  const id = useQueueStore(() => queueIdNow(sessionId));
  const held = useQueueStore((s) => itemNow(s.queues, sessionId, item.id));
  const autoSend = useQueueStore((s) => (s.automation.get(id) ?? DEFAULT_AUTOMATION).autoSend);
  const remove = useQueueStore((s) => s.remove);
  const projectPath = useSessionStore((s) => s.sessions.get(id)?.projectPath);
  return (
    <QueueItemEditModal
      item={held ?? item}
      notice={held ? undefined : LEFT_QUEUE_WORDS}
      autoSendEnabled={autoSend}
      sessionId={id}
      projectPath={projectPath}
      onClose={onClose}
      onSave={(patch) => saveQueueEdit(sessionId, item, patch)}
      onDelete={held ? () => {
        remove(id, item.id);
        onClose();
      } : undefined}
    />
  );
}
