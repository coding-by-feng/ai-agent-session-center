/**
 * @module fullEntry
 * One assistant reply whole (Dec 16 2026): a chat page carries 16K characters of each reply (TEXT_CAP), so a long
 * answer (a plan in Chinese reaches it at a third of the English length in bytes) ended with "the rest is in the
 * Terminal". The phone and the Formatted view now ask for that one reply by the key the page gave it
 * (`<line offset>:<index>`): the line at that offset is read and its entries built again without the page cap.
 *
 * Only an assistant reply is answered; a user prompt, a tool call or result, or anything else is null, so this never
 * reveals more of what the page's own rules (secret marks) judge. FULL_TEXT_MAX caps one reply as a backstop.
 */
import { open } from 'node:fs/promises';
import { claudeRecordEntries } from './claudeTranscript.js';
import { codexRecordEntries } from './codexTranscript.js';
import { NEWLINE, parseRecord, readRange } from './jsonlFile.js';

/** The most characters of one reply sent whole. */
export const FULL_TEXT_MAX = 1_000_000;
/** The longest transcript line read for it (a record carries more than its text). */
const LINE_MAX = 64 * 1024 * 1024;
const CHUNK = 256 * 1024;

const KEY = /^(\d{1,15}):(\d{1,4})$/;

/** The reply at `key` in `file`, whole up to FULL_TEXT_MAX; null when the key names no assistant reply. */
export async function readFullAssistantEntry(
  file: string,
  cli: 'claude' | 'codex',
  key: string,
): Promise<{ text: string; truncated?: true } | null> {
  const m = KEY.exec(key);
  if (!m) return null;
  const offset = Number(m[1]);
  const index = Number(m[2]);
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (offset >= size) return null;
    // A key's offset is the start of a line: the byte before it is a newline (or it is the file's start).
    if (offset > 0 && (await readRange(fh, offset - 1, offset))[0] !== NEWLINE) return null;
    const parts: Buffer[] = [];
    let at = offset;
    for (;;) {
      const buf = await readRange(fh, at, Math.min(at + CHUNK, size));
      if (buf.length === 0) break;
      const nl = buf.indexOf(NEWLINE);
      if (nl >= 0) { parts.push(buf.subarray(0, nl)); break; }
      parts.push(buf);
      at += buf.length;
      if (at - offset > LINE_MAX) return null;
    }
    const record = parseRecord(Buffer.concat(parts).toString('utf8'));
    if (record === null) return null;
    const drafts = cli === 'codex' ? codexRecordEntries(record, offset, FULL_TEXT_MAX) : claudeRecordEntries(record, FULL_TEXT_MAX);
    const entry = drafts[index];
    if (!entry || entry.kind !== 'assistant') return null;
    return entry.truncated ? { text: entry.text, truncated: true } : { text: entry.text };
  } finally {
    await fh.close();
  }
}
