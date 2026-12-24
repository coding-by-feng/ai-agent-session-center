/**
 * @module samePrompt
 * Is what a CLI reports (a transcript row, its UserPromptSubmit) the prompt that was sent to it?
 *
 * It comes back changed: a photo is a path on the Mac or an `[Image #1]` marker, a long paste is wrapped in
 * `<pasted_content>`, and a line break can be lost or added where the CLI cut the paste. So photos and spaces are left
 * out of the comparison. Shared by the chat's "just sent" bubbles and the server's queue. Pure.
 */
import { unwrapPastedContent } from './pastedContent.js';

/** A photo sent with a prompt is typed as its file's path (server/queueImages.ts), after the text. */
export const QUEUE_IMAGE_PATH_RE = /(?:\/private)?\/tmp\/claude-queue-images\/queue-img-\d+-[a-z0-9]+\.[A-Za-z0-9_]+/g;
const IMAGE_MARKER_RE = /\[Image #\d+\]/g;

/** Does the text carry a photo, as a path or a marker? */
export function namesPhoto(text: string): boolean {
  return text.search(QUEUE_IMAGE_PATH_RE) !== -1 || text.search(IMAGE_MARKER_RE) !== -1;
}

const bare = (text: string): string => unwrapPastedContent(text).replace(QUEUE_IMAGE_PATH_RE, '').replace(IMAGE_MARKER_RE, '').replace(/\s/g, '');

/** `sent`: the prompt's own words. `said`: what the CLI reports. Never two prompts that are nothing but a photo: they can't be told apart. */
export function samePrompt(sent: string, said: string): boolean {
  const words = bare(sent);
  return words !== '' && words === bare(said);
}
