// shellLines.ts — the command lines a phone ran in Commands, for the Mac's list (Dec 24 2026).
//
// Kept only while the shell itself is in front: what is typed to a program it started (a password prompt, an
// editor) is an answer, not a command, and is dropped. A line is put together from what the phone sent, so an arrow
// key's recalled line reads as "(from the shell's history)".

import type { FullControl } from './fullControl.js';
import { isShellProcessName } from './phoneFullRoutes.js';

const MAX_LINE = 400;
/** Escape sequences (arrows, paste marks). */
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|O.|.)?/g;

export interface ShellLinesDeps {
  control: Pick<FullControl, 'record'>;
  foregroundProcess(terminalId: string): string | null;
}

export function createShellLines(deps: ShellLinesDeps) {
  const lines = new Map<string, { text: string; recalled: boolean }>();
  return {
    typed(deviceId: string, terminalId: string, data: string): void {
      const key = `${deviceId}\n${terminalId}`;
      if (!isShellProcessName(deps.foregroundProcess(terminalId))) {
        lines.delete(key);
        return;
      }
      let { text, recalled } = lines.get(key) ?? { text: '', recalled: false };
      if (/\x1b(?:\[|O)[AB]/.test(data)) recalled = true;
      for (const ch of data.replace(ESCAPES, '')) {
        if (ch === '\r' || ch === '\n') {
          const line = text.trim();
          if (line || recalled) deps.control.record(deviceId, 'Ran a command', recalled ? `${line} (from the shell’s history)`.trim() : line);
          text = '';
          recalled = false;
        } else if (ch === '\x7f' || ch === '\b') text = text.slice(0, -1);
        else if (ch === '\x03' || ch === '\x15') { text = ''; recalled = false; }
        else if (ch >= ' ' && text.length < MAX_LINE) text += ch;
      }
      if (text || recalled) lines.set(key, { text, recalled });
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
