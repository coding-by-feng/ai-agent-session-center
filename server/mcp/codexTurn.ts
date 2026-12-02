// codexTurn.ts — the policy a Codex conversation's latest turn ran with, from its own rollout. Read from the end in
// growing steps; a turn context AASC cannot read answers null rather than an older one.
import { open } from 'node:fs/promises';
import { findCodexRollout } from '../codexRollout.js';
import { turnModeOf, type CodexMode } from './codexMode.js';

const STEPS = [256 * 1024, 4 * 1024 * 1024, 64 * 1024 * 1024];

interface LastTurn {
  found: boolean;
  payload: unknown;
}

function lastTurn(text: string, whole: boolean): LastTurn {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes('"turn_context"')) continue;
    try {
      const entry = JSON.parse(lines[i]) as { type?: unknown; payload?: unknown } | null;
      if (entry?.type === 'turn_context') return { found: true, payload: entry.payload };
    } catch {
      // Cut by the step's start: look further back. Still being written: the newest turn is not known, and an older
      // one may have been looser.
      if (i > 0 || whole) return { found: true, payload: null };
    }
  }
  return { found: false, payload: null };
}

async function lastPayload(sessionId: string, root?: string): Promise<unknown> {
  const file = await findCodexRollout(sessionId, root);
  if (file === null) return null;
  try {
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      for (const step of STEPS) {
        const length = Math.min(step, size);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, size - length);
        const turn = lastTurn(buffer.toString('utf8'), length === size);
        if (turn.found || length === size) return turn.payload;
      }
      return null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function codexTurnOf(sessionId: string, root?: string): Promise<CodexMode | null> {
  return turnModeOf(await lastPayload(sessionId, root));
}

/** The folder of the conversation's latest turn: `codex resume` from another one offers to open it there. */
export async function codexCwdOf(sessionId: string, root?: string): Promise<string | null> {
  const payload = await lastPayload(sessionId, root);
  const cwd = typeof payload === 'object' && payload !== null ? (payload as { cwd?: unknown }).cwd : null;
  return typeof cwd === 'string' ? cwd : null;
}
