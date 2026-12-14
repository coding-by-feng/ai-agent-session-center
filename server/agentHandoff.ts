/**
 * agentHandoff — what one agent CLI tells the next when a card switches agent (Dec 11 2026, agentSwitch.ts).
 *
 * No agent CLI can resume another's conversation, so the card's record is written down: its folder, what the
 * person asked (newest last), the last answer, the files the agent changed, and where the previous agent's own
 * transcript lives. The file goes under the app's data folder, never into the project, and the new agent's first
 * prompt names it (a short single line, so nothing long is quoted into a shell).
 */
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '../src/types/index.js';

/** Prompts carried over at most, newest kept. */
export const HANDOFF_MAX_PROMPTS = 40;
/** One prompt or answer is cut past this many characters. */
export const HANDOFF_MAX_ENTRY_CHARS = 4_000;
/** Files listed at most. */
export const HANDOFF_MAX_FILES = 60;

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'edit', 'write']);

export type HandoffSource = Pick<Session, 'sessionId' | 'title' | 'projectPath' | 'promptHistory' | 'responseLog' | 'toolLog'>
  & { transcriptPath?: string | null };

function cut(text: string): string {
  const t = text.trim();
  return t.length > HANDOFF_MAX_ENTRY_CHARS ? `${t.slice(0, HANDOFF_MAX_ENTRY_CHARS)}\n… (cut)` : t;
}

/** Paths the agent wrote or edited, first seen first, without duplicates. */
export function touchedFiles(toolLog: Session['toolLog'] | undefined): string[] {
  const seen = new Set<string>();
  for (const entry of toolLog ?? []) {
    if (!EDIT_TOOLS.has(entry.tool) || entry.failed) continue;
    const path = entry.input.trim().split('\n')[0]?.trim();
    if (path && !seen.has(path)) seen.add(path);
  }
  return [...seen].slice(-HANDOFF_MAX_FILES);
}

/** The handoff text. Pure: the caller writes it. */
export function buildHandoff(session: HandoffSource, from: string, to: string, at = new Date()): string {
  const prompts = (session.promptHistory ?? []).filter((p) => p.text.trim() && !p.text.trimStart().startsWith('<'));
  const kept = prompts.slice(-HANDOFF_MAX_PROMPTS);
  const lastAnswer = (session.responseLog ?? []).at(-1)?.text ?? '';
  const files = touchedFiles(session.toolLog);
  const lines: string[] = [
    `# Handoff: ${session.title?.trim() || 'Untitled session'}`,
    '',
    `You are ${to}, taking over this work from ${from} on ${at.toISOString()}. The person switched agents; the work is the same.`,
    `Read this, look at the folder's current state, then continue from where ${from} stopped. If the next step is unclear, ask.`,
    '',
    `- Folder: ${session.projectPath || '(unknown)'}`,
    `- Previous agent: ${from} (session ${session.sessionId})`,
  ];
  if (session.transcriptPath) lines.push(`- ${from}'s full transcript (JSONL), if you need detail: ${session.transcriptPath}`);
  lines.push('', `## What the person asked (${kept.length} of ${prompts.length}, oldest first)`, '');
  if (kept.length === 0) lines.push('(nothing yet)');
  kept.forEach((p, i) => lines.push(`${i + 1}. ${cut(p.text).replace(/\n/g, '\n   ')}`));
  lines.push('', `## ${from}'s last answer`, '', lastAnswer.trim() ? cut(lastAnswer) : '(none recorded)');
  lines.push('', '## Files changed', '');
  if (files.length === 0) lines.push('(none recorded)');
  for (const f of files) lines.push(`- ${f}`);
  lines.push('');
  return lines.join('\n');
}

/** Writes the handoff atomically under `dir` and answers its path. */
export function writeHandoff(dir: string, sessionId: string, text: string, now = Date.now()): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  const path = join(dir, `${safe}-${now}.md`);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
  return path;
}

/** The new agent's first prompt: one line, the path in plain sight. */
export function handoffPrompt(from: string, path: string): string {
  return `You're taking over this session from ${from}. Read the handoff at ${path} first, then continue the work.`;
}
