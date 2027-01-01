/**
 * noteText.ts — the words of a note above the agent's input box (`session.terminalNote`, Jan 2 2027), for its card.
 * The Mac reads them off the terminal: plain text, one paragraph or bullet a line, `code` in backticks.
 */
import type { TerminalNote } from '@/types';

export interface NoteLine {
  bullet: boolean;
  text: string;
}

const BULLET_RE = /^[-•*]\s+/;

export function noteLines(more: string): NoteLine[] {
  return more.split('\n').filter((line) => line.trim() !== '')
    .map((line) => ({ bullet: BULLET_RE.test(line), text: line.replace(BULLET_RE, '') }));
}

/** A line in parts: `code` between backticks, and what stands around it. */
export function inlineParts(text: string): { code: boolean; text: string }[] {
  return text.split(/(`[^`]+`)/).filter((part) => part !== '')
    .map((part) => (/^`[^`]+`$/.test(part) ? { code: true, text: part.slice(1, -1) } : { code: false, text: part }));
}

/** Claude's answer that puts the note into the terminal's input box. */
const TO_CHAT_RE = /^chat in main session$/i;
const UNDERSTOOD_RE = /^understood$/i;

export const goesToChat = (label: string): boolean => TO_CHAT_RE.test(label.trim());

/** What closes the note once it has gone into this device's own message box: "Understood", else Dismiss. */
export function closingKey(note: TerminalNote): string {
  return note.options.find((o) => UNDERSTOOD_RE.test(o.label.trim()))?.key ?? '0';
}

/** The note as a quote to ask about, as Claude itself writes it into the terminal's box. */
export function noteQuote(note: TerminalNote): string {
  const body = [`${note.label} · ${note.text}`, ...(note.more ? ['', ...note.more.split('\n')] : [])];
  return ['Here is a note offered by a side agent:', ...body.map((line) => (line === '' ? '>' : `> ${line}`)), '', ''].join('\n');
}
