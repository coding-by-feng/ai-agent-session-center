/**
 * agyModelCatalog — Antigravity's models, from its own `agy models` (Dec 25 2026; probed on 1.6.4):
 * `gemini-helium-high<TAB>Gemini Helium (High)`, one line per model and effort. Cached 30 min like Claude's list.
 */
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { AgentModelOption } from '../src/types/api.js';
import { AGY_SLUG_RE, sortEfforts, splitAgySlug } from '../src/lib/agentModels.js';

export const AGY_MODEL_CACHE_TTL_MS = 30 * 60 * 1000;
/** A failure is kept this long, so reopening the sheet doesn't start a login shell each time. */
export const AGY_MODEL_RETRY_MS = 10_000;
const AGY_MODEL_QUERY_TIMEOUT_MS = 20_000;

export function parseAgyModels(stdout: string): AgentModelOption[] {
  const byId = new Map<string, AgentModelOption>();
  for (const line of stdout.split(/\r?\n/)) {
    const [slug = '', name = ''] = line.split('\t').map((part) => part.trim());
    if (!name || !AGY_SLUG_RE.test(slug)) continue;
    const { model, effort } = splitAgySlug(slug);
    const known = byId.get(model);
    const label = effort ? name.replace(/\s*\([^()]*\)$/, '') : name;
    byId.set(model, { id: model, label: known?.label ?? label, efforts: sortEfforts([...(known?.efforts ?? []), ...(effort ? [effort] : [])]) });
  }
  return [...byId.values()];
}

/**
 * The model on agy's bottom line (`auto · Gemini Hydrogen · low`), as an id from `models`; null when it isn't there.
 * It is right at once after a `/model`; the hooks name the model only with the next prompt.
 */
export function agyModelOnScreen(rows: readonly string[], models: readonly AgentModelOption[]): { model: string; effort: string | null } | null {
  const last = [...rows].reverse().find((row) => row.trim() !== '');
  const parts = (last ?? '').split('·').map((part) => part.trim());
  for (const [i, part] of parts.entries()) {
    const entry = models.find((m) => m.label === part);
    if (!entry) continue;
    const effort = (parts[i + 1] ?? '').toLowerCase();
    if (entry.efforts.length === 0) return { model: entry.id, effort: null };
    return entry.efforts.includes(effort) ? { model: entry.id, effort } : null;
  }
  return null;
}

function queryAgy(): Promise<string> {
  // Packaged macOS apps inherit a minimal PATH; a login shell finds the user's `agy`.
  const shell = process.env.SHELL || '/bin/sh';
  return new Promise((resolve, reject) => {
    const child = execFile(shell, ['-lc', 'exec agy models'], { cwd: tmpdir(), timeout: AGY_MODEL_QUERY_TIMEOUT_MS, maxBuffer: 256 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin?.end();
  });
}

let cached: { models: AgentModelOption[]; at: number } | null = null;
let refresh: Promise<AgentModelOption[]> | null = null;
let failed: { error: unknown; at: number } | null = null;

export async function getAgyModels(query: () => Promise<string> = queryAgy): Promise<AgentModelOption[]> {
  if (cached && Date.now() - cached.at < AGY_MODEL_CACHE_TTL_MS) return cached.models;
  if (!cached && failed && Date.now() - failed.at < AGY_MODEL_RETRY_MS) throw failed.error;
  refresh ??= (async () => {
    try {
      const models = parseAgyModels(await query());
      if (models.length === 0) throw new Error('agy models listed none');
      cached = { models, at: Date.now() };
      return models;
    } catch (error) {
      failed = { error, at: Date.now() };
      if (cached) return cached.models;
      throw error;
    } finally {
      refresh = null;
    }
  })();
  return refresh;
}

/** Test seam. */
export function resetAgyModelsForTests(): void {
  cached = null;
  failed = null;
  refresh = null;
}
