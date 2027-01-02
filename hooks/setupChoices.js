// setupChoices.js — what the setup wizard offers for "Which AI CLIs do you want to hook?", and which one is the default.

const NAMES = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity' };
const named = (ids) => ids.map((id) => NAMES[id] ?? id).join(', ');
const sameSet = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * The choices, and the index of the one that is on now: pressing Enter in a second setup must change nothing, so a set
 * none of the choices covers gets a choice of its own.
 * @param {string[] | undefined} enabled `enabledClis` of the existing config
 * @param {NodeJS.Platform} [platform] OpenCode's and Antigravity's hooks aren't installed on Windows
 * @returns {{ options: { label: string, value: string[] }[], current: number }}
 */
export function cliChoices(enabled, platform = process.platform) {
  const all = ['claude', 'codex', 'opencode', 'antigravity'];
  const options = [
    { label: 'Claude Code only', value: ['claude'] },
    { label: 'Claude Code + Codex', value: ['claude', 'codex'] },
    ...(platform === 'win32' ? [] : [{ label: `All (${named(all)})`, value: all }]),
  ];
  const known = Array.isArray(enabled) ? [...new Set(enabled)].filter((id) => Object.hasOwn(NAMES, id)) : [];
  const on = known.length > 0 ? known : ['claude'];
  const current = options.findIndex((o) => sameSet(o.value, on));
  if (current >= 0) return { options, current };
  return { options: [...options, { label: `As now (${named(on)})`, value: on }], current: options.length };
}
