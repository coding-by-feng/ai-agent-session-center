// promptText.ts — a prompt as it is typed into a terminal: the same for one sent now (promptRouter.ts) and one of the
// queue (queueItemSend.ts).

/**
 * The text as typed: line breaks as "\n" (a "\r" would press Enter mid-prompt),
 * no other control bytes (an Esc sequence could drive the TUI), trailing blanks
 * dropped as the phone's compose box does.
 */
export function cleanPromptText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, '')
    .replace(/\s+$/, '');
}

/** An item of the queue: its text stores a line break as `\n`, written out. */
export const queuedPromptText = (text: string): string => cleanPromptText(text.replace(/\\n/g, '\n'));
