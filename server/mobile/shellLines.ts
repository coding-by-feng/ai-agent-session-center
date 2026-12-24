// shellLines.ts — the command lines a phone ran in Commands, for the Mac's list (Dec 24 2026).
//
// A record to look back on, not a complete audit: a shell that is open can always do more than its typed lines show.
// A line is put together from what the phone sent while the shell itself is in front. A key this can't follow (an
// arrow, Tab, Ctrl-R, a yank…) marks the line as edited, so Enter is never passed over in silence. What is typed to
// another program (a password prompt, an editor, ssh) is never written down: only that program's name is, once.
// Of several lines sent at once only the first is kept: the later ones may be answers to it.

import type { FullControl } from './fullControl.js';
import { isShellProcessName } from './phoneFullRoutes.js';

const MAX_LINE = 400;
/** The marks around pasted text; every other escape sequence edits the line. */
const PASTE_MARKS = /\x1b\[20[01]~/g;
const ESCAPES = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|O.|.)?/g;
const EDITED = '(edited with keys, may differ)';

export interface ShellLinesDeps {
  control: Pick<FullControl, 'record'>;
  foregroundProcess(terminalId: string): string | null;
}

interface Typing {
  text: string;
  edited: boolean;
  /** The other program being typed into, already on the list. */
  program?: string;
}

const EMPTY: Typing = { text: '', edited: false };

/** One key after another onto a line; `ran` on Enter (Ctrl-O runs the line too). */
function take(from: Typing, data: string): { ran: Typing | null; rest: string; line: Typing } {
  let { text, edited } = from;
  for (let i = 0; i < data.length; i += 1) {
    const ch = data[i];
    if (ch === '\r' || ch === '\n' || ch === '\x0f') return { ran: { text, edited }, rest: data.slice(i + 1), line: EMPTY };
    if (ch === '\x7f' || ch === '\b') text = text.slice(0, -1);
    else if (ch === '\x03') { text = ''; edited = false; }
    else if (ch === '\x15') text = '';
    else if (ch < ' ') edited = true;
    else if (text.length < MAX_LINE) text += ch;
  }
  return { ran: null, rest: '', line: { text, edited } };
}

function countLines(data: string): number {
  return data.split(/[\r\n\x0f]+/).slice(0, -1).filter((line) => line.trim() !== '').length;
}

export function createShellLines(deps: ShellLinesDeps) {
  const lines = new Map<string, Typing>();
  return {
    typed(deviceId: string, terminalId: string, data: string): void {
      const key = `${deviceId}\n${terminalId}`;
      const front = deps.foregroundProcess(terminalId);
      if (!isShellProcessName(front)) {
        const program = front?.split('/').pop() || 'a program';
        if (lines.get(key)?.program !== program) deps.control.record(deviceId, 'Typed into a program', program);
        lines.set(key, { ...EMPTY, program });
        return;
      }
      const plain = data.replace(PASTE_MARKS, '');
      const { text, edited } = lines.get(key) ?? EMPTY;
      const start = { text, edited: edited || plain.includes('\x1b') };
      const { ran, rest, line } = take(start, plain.replace(ESCAPES, ''));
      if (ran) {
        const more = countLines(rest);
        const words = [ran.text.trim(), ran.edited ? EDITED : ''].filter(Boolean).join(' ');
        if (words || more) deps.control.record(deviceId, 'Ran a command', `${words}${more ? ` and ${more} more line${more === 1 ? '' : 's'}` : ''}`.trim());
      }
      // What follows the last Enter of the same message belongs to a line this can't tell from an answer.
      const next = ran ? { text: '', edited: /[^\r\n\x0f]$/.test(rest) } : line;
      if (next.text || next.edited) lines.set(key, next);
      else lines.delete(key);
    },
    forget(deviceId: string): void {
      for (const key of lines.keys()) if (key.startsWith(`${deviceId}\n`)) lines.delete(key);
    },
  };
}

export type ShellLines = ReturnType<typeof createShellLines>;

let current: ShellLines | null = null;
export function setShellLines(lines: ShellLines | null): void {
  current = lines;
}

/** What a phone typed into Commands over HTTP (its input line); the live connection notes its own keys. */
export function notePhoneShellInput(deviceId: string | null, terminalId: string, data: string): void {
  if (deviceId) current?.typed(deviceId, terminalId, data);
}
