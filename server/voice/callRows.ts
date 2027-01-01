// callRows.ts — what was said on a call to one session while it was busy, as rows (Jan 2 2027): one row for each thing
// said, with the photos and files added for it, in the order they will go. The call screen lists them; the person edits,
// reorders or deletes them, then sends them all (sessionBrain.ts). Pure.

import { basename } from 'path';
import type { CallAttachment } from './callAttach.js';

export interface CallRow {
  id: string;
  text: string;
  files: readonly CallAttachment[];
}

/** The longest text one row can be edited to. */
export const ROW_TEXT_MAX = 4_000;

/** Two things said, as one: a full stop between them unless the first already ends. */
export function joinSaid(a: string, b: string): string {
  const first = a.trim();
  if (first === '' || b.trim() === '') return first || b.trim();
  return `${first}${/[.!?。！？…]$/.test(first) ? '' : '.'} ${b.trim()}`;
}

export const wordsOf = (rows: readonly CallRow[]): string => rows.reduce((sum, r) => joinSaid(sum, r.text), '');

export const filesOf = (rows: readonly CallRow[]): CallAttachment[] => rows.flatMap((r) => r.files);

/** The rows as one message. With several, each file's saved name follows the words it came with. */
export function messageOf(rows: readonly CallRow[]): string {
  if (rows.length < 2) return wordsOf(rows);
  return wordsOf(rows.map((r) => {
    const names = r.files.flatMap((f) => (f.path ? [`[${basename(f.path)}]`] : []));
    return names.length === 0 ? r : { ...r, text: `${r.text.replace(/[.\s]+$/, '')} ${names.join(' ')}` };
  }));
}

/** A row's words with its files written out, for a prompt that carries only text; skills lead, as they are typed. */
export function typedText(row: CallRow, files: readonly CallAttachment[] = row.files): string {
  const skills = files.filter((f) => f.kind === 'skill').map((f) => f.name);
  const paths = files.flatMap((f) => (f.path ? [`${f.kind} ${f.name} at ${f.path}`] : []));
  const said = [...skills, row.text].filter(Boolean).join(' ');
  return paths.length === 0 ? said : `${said} (With it: ${paths.join('; ')})`;
}

/** A row's place among the things said ("row12" is the twelfth), whatever order the list was put in. */
export const saidNo = (row: CallRow): number => Number(row.id.replace(/\D+/g, '')) || 0;

/** Rows that were not taken, back among the kept ones: in front of what was said after them. */
export function putBackRows(held: readonly CallRow[], back: readonly CallRow[]): readonly CallRow[] {
  if (back.length === 0) return held;
  const first = Math.min(...back.map(saidNo));
  const at = held.findIndex((r) => saidNo(r) > first);
  return at === -1 ? [...held, ...back] : [...held.slice(0, at), ...back, ...held.slice(at)];
}

/** Puts files on the thing said last: added after its words, before they went. */
export function withFiles(rows: readonly CallRow[], files: readonly CallAttachment[]): readonly CallRow[] {
  if (files.length === 0 || rows.length === 0) return rows;
  const last = Math.max(...rows.map(saidNo));
  return rows.map((r) => (saidNo(r) === last ? { ...r, files: [...r.files, ...files] } : r));
}

/** The rows in the order of `ids`; one not named keeps its place after them. */
export function inOrderOf(rows: readonly CallRow[], ids: readonly string[]): readonly CallRow[] {
  const named = [...new Set(ids)].flatMap((id) => rows.filter((r) => r.id === id));
  return [...named, ...rows.filter((r) => !ids.includes(r.id))];
}
