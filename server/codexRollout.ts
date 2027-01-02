/**
 * @module codexRollout
 * Where a Codex session writes its rollout: `<CODEX_HOME>/sessions/YYYY/MM/DD/
 * rollout-<started-at>-<session id>.jsonl`. The Codex hook reports no transcript path,
 * so the session runtime (model + effort per turn) finds the file by its id.
 */
import { lstatSync, readdirSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODEX_MAX_DAY_DIRS } from './planUsageSources.js';

/** A Codex thread id. It becomes part of a file name, so nothing else is accepted. */
const CODEX_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read per call, like `commandIndex.ts`, so an env change needs no restart. */
export function codexHome(): string {
  return process.env.CODEX_HOME || join(homedir(), '.codex');
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

const newestFirst = (names: string[], shape: RegExp): string[] =>
  names.filter((n) => shape.test(n)).sort().reverse();

/**
 * The rollout file of Codex session `sessionId`, or `null`. Day folders are walked
 * newest first (a rollout lives in the folder of the day its session BEGAN), at most
 * `maxDayDirs` of them; a symlink is never returned.
 */
export async function findCodexRollout(
  sessionId: string,
  root: string = codexHome(),
  maxDayDirs: number = CODEX_MAX_DAY_DIRS,
): Promise<string | null> {
  if (!CODEX_SESSION_ID_RE.test(sessionId)) return null;
  const suffix = `-${sessionId.toLowerCase()}.jsonl`;
  const base = join(root, 'sessions');
  let walked = 0;
  for (const year of newestFirst(await namesIn(base), /^\d{4}$/)) {
    for (const month of newestFirst(await namesIn(join(base, year)), /^\d{2}$/)) {
      for (const day of newestFirst(await namesIn(join(base, year, month)), /^\d{2}$/)) {
        if (walked++ >= maxDayDirs) return null;
        const dir = join(base, year, month, day);
        const name = (await namesIn(dir)).find((n) => n.startsWith('rollout-') && n.toLowerCase().endsWith(suffix));
        if (!name) continue;
        const path = join(dir, name);
        try {
          if ((await lstat(path)).isFile()) return path;
        } catch {
          // vanished between readdir and lstat
        }
      }
    }
  }
  return null;
}

const DAY_MS = 86_400_000;

/** The day folder `at` falls in, as Codex names it: local time. */
const dayFolder = (at: number): string[] => {
  const d = new Date(at);
  return [String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')];
};

/**
 * Is the rollout of Codex session `sessionId` on this disk? Synchronous and at most three folders: a thread id is a
 * UUIDv7, whose first 48 bits are when it began, and that is the day folder its rollout is in (the day either side
 * covers a clock or time zone that has moved since). False when that cannot be told: an id of another shape, or a
 * file that is somewhere else.
 */
export function codexRolloutOnDisk(sessionId: string, root: string = codexHome()): boolean {
  if (!CODEX_SESSION_ID_RE.test(sessionId) || sessionId[14] !== '7') return false;
  const began = Number.parseInt(sessionId.slice(0, 8) + sessionId.slice(9, 13), 16);
  const suffix = `-${sessionId.toLowerCase()}.jsonl`;
  return [began, began - DAY_MS, began + DAY_MS].some((at) => {
    const dir = join(root, 'sessions', ...dayFolder(at));
    try {
      const name = readdirSync(dir).find((n) => n.startsWith('rollout-') && n.toLowerCase().endsWith(suffix));
      return name !== undefined && lstatSync(join(dir, name)).isFile();
    } catch {
      return false; // no such day folder, or it cannot be read
    }
  });
}
