// Real screens of Claude Code 2.1.357 and Codex 0.179.0 (test/fixtures/agent-screens.json), as headlessScreen.ts renders
// a terminal: rows of cells. A row in the file is its text, or [text, the column ranges drawn dim].
import { readFileSync } from 'node:fs';
import type { ScreenCell } from '../../server/headlessScreen.js';

type Row = string | [string, number[][]];

const { screens } = JSON.parse(readFileSync(new URL('../fixtures/agent-screens.json', import.meta.url), 'utf8')) as {
  screens: Record<string, { cols: number; rows: Row[] }>;
};

/** One recorded screen: full-width rows of cells. */
export function agentScreen(name: string): ScreenCell[][] {
  const { cols, rows } = screens[name];
  return rows.map((row) => {
    const [text, dims] = typeof row === 'string' ? [row, [] as number[][]] : row;
    return [...text.padEnd(cols, ' ')].map((ch, i) => ({ ch, dim: dims.some(([a, b]) => i >= a && i <= b) }));
  });
}

/** Any rows, drawn plainly. */
export const plainScreen = (...lines: string[]): ScreenCell[][] =>
  lines.map((l) => [...l.padEnd(60, ' ')].map((ch) => ({ ch, dim: false })));

/** The text of a recorded screen's rows. */
export const screenText = (name: string): string[] => agentScreen(name).map((r) => r.map((c) => c.ch).join('').trimEnd());
