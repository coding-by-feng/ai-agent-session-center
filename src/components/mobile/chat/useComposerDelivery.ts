/**
 * useComposerDelivery — what the message box's Send and Q do with what is in it (Dec 24 2026).
 *
 * The box empties once the Mac has the message, not when a button is pressed: when the Mac can't be reached or refuses,
 * the text and the photos are still there, and pressing again is safe (promptApi's key). Meanwhile the box is locked.
 */
import { useCallback } from 'react';
import type { Session } from '@/types';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { queueIdNow } from '@/stores/queueStore';
import { detectCli } from '@/lib/cliDetect';
import { withVideoPaths } from '@/lib/chat/videoAttach';
import { isTerminalOnlyCommand } from '@/lib/terminalOnlyCommands';
import { pickerSheetForText, type ComposerDecision } from '@/lib/chat/composerAction';
import { showToast } from '@/components/ui/ToastContainer';
import { usePromptSender, type OutgoingMessage, type SendResult } from './usePromptSender';
import type { ComposerMedia } from './useComposerMedia';

export interface DeliveryDeps {
  session: Session;
  decision: ComposerDecision;
  /** What the box holds, without the spaces at its end. */
  text: string;
  hasContent: boolean;
  media: ComposerMedia;
  /** A bare `/model` or `/effort`: its choices are a sheet. */
  onPicker: (focus: 'model' | 'effort') => void;
  /** Desktop: a command whose answer is a screen of the CLI's own. */
  runInTerminal?: (command: string) => void;
}

/** Take what was sent out of the draft, also when the session changed its id meanwhile. Words added since stay. */
function takeFromDraft(sessionId: string, sent: string): void {
  const { drafts, setDraft } = useComposerDraftStore.getState();
  for (const id of new Set([sessionId, queueIdNow(sessionId)])) {
    const now = drafts[id] ?? '';
    if (now.startsWith(sent)) setDraft(id, now.slice(sent.length).trimStart());
  }
}

export function useComposerDelivery({ session, decision, text, hasContent, media, onPicker, runInTerminal }: DeliveryDeps) {
  const { sessionId, pendingRequest } = session;
  const cli = detectCli(session);
  const sender = usePromptSender(sessionId);
  const { send, sendInOrder, queue, denyAndTell } = sender;
  const sending = sender.state.phase === 'sending';
  const { images, reading, videos, clear } = media;

  const submit = useCallback(async (how: 'send' | 'queue') => {
    if (sending || !hasContent || !(how === 'queue' ? decision.canQueue : decision.canSend)) return;
    if (reading) {
      showToast('Wait for the photo to load.', 'info');
      return;
    }
    if (videos.uploading) {
      showToast('Wait for the video to finish uploading.', 'info');
      return;
    }
    const picker = pickerSheetForText(text, cli);
    if (picker) {
      onPicker(picker);
      return;
    }
    // `/mcp`, `/config`…: the CLI answers with a screen of its own, which only the terminal shows.
    if (runInTerminal && images.length === 0 && videos.videos.length === 0 && isTerminalOnlyCommand(text, cli)) {
      takeFromDraft(sessionId, text);
      runInTerminal(text.trim());
      return;
    }
    const message: OutgoingMessage = { text: withVideoPaths(text, videos.paths), images };
    let result: SendResult;
    if (how === 'queue') result = await queue(message);
    else if (decision.action === 'deny-and-tell') result = await denyAndTell(message, pendingRequest);
    else result = await send(message);
    if (!result.ok) return;
    takeFromDraft(sessionId, text);
    clear({ images, videoKeys: videos.videos.map((v) => v.key) });
  }, [sending, hasContent, decision, videos, images, reading, text, cli, onPicker, runInTerminal, queue, denyAndTell, send, pendingRequest, sessionId, clear]);

  /** `/model sonnet`, then `/effort high`: each waits until the one before has landed. */
  const runCommands = useCallback(async (commands: string[]) => {
    const messages = commands.map((command) => ({ text: command }));
    if (!decision.commandsWait) {
      await sendInOrder(messages);
      return;
    }
    // A dialog or a turn in progress would take the keys: they wait in the queue, in order.
    for (const message of messages) {
      if (!(await queue(message)).ok) return;
    }
  }, [decision.commandsWait, sendInOrder, queue]);

  return { state: sender.state, dismiss: sender.dismiss, sending, submit, runCommands, sendReply: send };
}
