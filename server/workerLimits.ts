// workerLimits.ts — the worker limits of server-config.json, read again when the file changes.
//
// Only the three limits are live (`mcp.maxLiveWorkers`, `mcp.roomMaxLiveWorkers`, `mcp.maxLiveWorkersTotal`): every
// other setting is still read once, at start. A file that cannot be read or parsed keeps the last good limits, so a
// half-written save never lifts or drops one. Read when a limit is asked for, with one stat each time: no watcher to leak.

import { readFileSync, statSync } from 'fs';
import type { ServerConfig } from '../src/types/settings.js';
import log from './logger.js';

type McpConfig = ServerConfig['mcp'];

export const LIVE_LIMIT_KEYS = ['maxLiveWorkers', 'roomMaxLiveWorkers', 'maxLiveWorkersTotal'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The limits a parsed file holds, and nothing else of it; null when its shape is wrong. */
function limitsOf(parsed: unknown): McpConfig | null {
  if (!isRecord(parsed)) return null;
  const mcp = parsed.mcp ?? {};
  if (!isRecord(mcp)) return null;
  return Object.fromEntries(LIVE_LIMIT_KEYS.filter((k) => k in mcp).map((k) => [k, mcp[k]])) as McpConfig;
}

/** A reader of the live limits in `path`; `initial` until the file first reads well. */
export function createLimitsReader(path: string, initial: McpConfig | undefined): () => McpConfig | undefined {
  let last = initial;
  let seen = '';
  return () => {
    try {
      const { ino, mtimeMs, size } = statSync(path);
      const stamp = `${ino}:${mtimeMs}:${size}`;
      if (stamp === seen) return last;
      const text = readFileSync(path, 'utf8');
      // Read, whatever it holds: only a failed read is tried again.
      seen = stamp;
      const next = limitsOf(JSON.parse(text));
      if (next === null) throw new Error('not a settings object');
      last = next;
    } catch (err: unknown) {
      log.debug('mcp', `worker limits kept, server-config.json not read: ${err instanceof Error ? err.message : String(err)}`);
    }
    return last;
  };
}
