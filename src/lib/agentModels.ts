/**
 * agentModels — the model names of OpenCode and Antigravity (Dec 25 2026), shared by the server and the phone.
 * Import-free. Claude's and Codex's lists are claudeModels.ts and the Codex catalog.
 *
 * agy names a model and its effort in one slug (`gemini-helium-high`); OpenCode names a model `provider/id` and its
 * effort apart, as a "variant".
 */

/** Weakest first. */
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const EFFORTS: ReadonlySet<string> = new Set(EFFORT_ORDER);

/** What agy accepts after `/model`, and all AASC ever types there. */
export const AGY_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
/** An OpenCode variant or an effort level: one plain word. */
export const AGENT_EFFORT_RE = /^[a-z][a-z0-9_-]{0,23}$/i;

/** `gemini-helium-high` → its model and its effort; a slug with no effort in it is all model. */
export function splitAgySlug(slug: string): { model: string; effort: string | null } {
  const cut = slug.lastIndexOf('-');
  const last = cut > 0 ? slug.slice(cut + 1).toLowerCase() : '';
  return EFFORTS.has(last) ? { model: slug.slice(0, cut), effort: last } : { model: slug, effort: null };
}

/** The slug for a model at an effort. */
export const agySlug = (model: string, effort: string | null): string => (effort ? `${model}-${effort}` : model);

/** Levels weakest first; ones we don't know keep their place at the end. */
export function sortEfforts(levels: readonly string[]): string[] {
  const rank = (level: string): number => {
    const at = (EFFORT_ORDER as readonly string[]).indexOf(level.toLowerCase());
    return at < 0 ? EFFORT_ORDER.length : at;
  };
  return [...new Set(levels)].sort((a, b) => rank(a) - rank(b));
}
