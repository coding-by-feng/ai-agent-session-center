/**
 * opencodeControl — ask the AASC plugin inside a running OpenCode for its models, or to switch one (Dec 25 2026).
 *
 * OpenCode's TUI has no command that takes a model name, and a dashboard OpenCode's server is a private child with no
 * address. The plugin (hooks/opencode-plugin/server.js) is inside it: a request file goes into a 0700 folder beside
 * the hook queue, named for the terminal, and its answer comes back beside it.
 */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { AgentModelOption } from '../src/types/api.js';
import { AGENT_EFFORT_RE, sortEfforts } from '../src/lib/agentModels.js';
import { hookQueueDir } from './hookQueueDir.js';

/** The plugin looks every 400 ms, and its first model list takes a moment. */
export const CONTROL_WAIT_MS = 6_000;
const CONTROL_POLL_MS = 100;
/** The plugin starts no switch in the last of our wait, so "didn't answer" means it didn't change. */
const SWITCH_MARGIN_MS = 1_500;
const TERMINAL_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_MODELS = 500;

const word = z.string().min(1).max(200);
const answerSchema = z.object({
  ok: z.boolean(),
  code: z.string().max(40).optional(),
  models: z.array(z.object({ id: word, label: word, provider: word, efforts: z.array(z.string()).max(20) })).optional(),
  current: z.object({ model: word, effort: z.string().max(40).nullable() }).nullable().optional(),
});
type ControlAnswer = z.infer<typeof answerSchema>;

export type ControlRequest =
  | { op: 'list'; sessionID?: string }
  | { op: 'switch'; sessionID: string; model: string; effort: string | null };

export interface OpencodeModels {
  models: AgentModelOption[];
  current: { model: string; effort: string | null } | null;
}

export const controlDir = (): string => join(hookQueueDir(), 'opencode-control');

async function ownDir(dir: string): Promise<boolean> {
  await mkdir(dir, { mode: 0o700 }).catch(() => undefined);
  const st = await lstat(dir).catch(() => null);
  return !!st && st.isDirectory() && st.uid === process.getuid?.() && (st.mode & 0o077) === 0;
}

/** The plugin's answer, or null when nothing in that terminal answers (no plugin, an old one, an ended agent). */
export async function askOpencode(
  terminalId: string, request: ControlRequest, { dir = controlDir(), waitMs = CONTROL_WAIT_MS } = {},
): Promise<ControlAnswer | null> {
  if (!TERMINAL_ID_RE.test(terminalId) || !(await ownDir(dir))) return null;
  const id = randomUUID();
  const file = join(dir, `${terminalId}.req.json`);
  const reply = join(dir, `${terminalId}.${id}.res.json`);
  // Answers that came after an earlier wait ended (one request at a time per terminal: agentModelRouter).
  for (const name of await readdir(dir).catch(() => [])) {
    if (name.startsWith(`${terminalId}.`) && name.includes('.res.json')) await rm(join(dir, name), { force: true });
  }
  const message = { id, until: Date.now() + waitMs - SWITCH_MARGIN_MS, ...request };
  await writeFile(`${file}.${id}.tmp`, JSON.stringify(message), { mode: 0o600, flag: 'wx' });
  await rename(`${file}.${id}.tmp`, file);
  const until = Date.now() + waitMs;
  try {
    while (Date.now() < until) {
      await new Promise((done) => setTimeout(done, CONTROL_POLL_MS));
      const text = await readFile(reply, 'utf8').catch(() => null);
      if (text === null) continue;
      const parsed = answerSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : null;
    }
    return null;
  } catch {
    return null;
  } finally {
    // An unread request must not be acted on later, when nobody waits for it.
    await rm(file, { force: true });
    await rm(reply, { force: true });
  }
}

/** A list answer, cleaned for a browser. */
export function opencodeModelsFrom(answer: ControlAnswer): OpencodeModels {
  const models = (answer.models ?? []).slice(0, MAX_MODELS).map((m) => ({
    ...m, efforts: sortEfforts(m.efforts.filter((e) => AGENT_EFFORT_RE.test(e))),
  }));
  return { models, current: answer.current ?? null };
}
