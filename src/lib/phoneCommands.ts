/**
 * phoneCommands.ts — the phone's commands and skills, with the last list kept on the phone (Dec 27 2026). The Mac lists
 * them in a few milliseconds; the wait was the trip to the phone, taken again every 30 s and after every reload.
 */
import { fetchCommandIndex, type CommandEntry } from './commandIndex';
import { dropList, listsEpoch, readList, saveList, signedOut } from './phoneListCache';

type Cli = 'claude' | 'codex';

const listName = (cli: Cli, projectPath: string | null | undefined): string => `commands.${cli}|${projectPath ?? ''}`;

const isEntry = (v: unknown): v is CommandEntry => {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return typeof e.name === 'string' && typeof e.description === 'string'
    && (e.cli === 'claude' || e.cli === 'codex') && (e.kind === 'command' || e.kind === 'skill')
    && ['project', 'global', 'plugin', 'builtin'].includes(e.source as string)
    && (e.pluginName === undefined || typeof e.pluginName === 'string')
    && (e.uses === undefined || typeof e.uses === 'number');
};

/** The last list this phone got for this CLI and project, or null. */
export function keptCommands(cli: Cli, projectPath: string | null | undefined): CommandEntry[] | null {
  return readList(listName(cli, projectPath), (data) => {
    const entries = Array.isArray(data) ? data.filter(isEntry) : [];
    return entries.length > 0 ? entries : null;
  });
}

/** Answers already kept: the same one comes back for 30 s, once per "/". */
const saved = new WeakSet<CommandEntry[]>();

/**
 * The Mac's list now (at most every 30 s, fetchCommandIndex), kept for next time. When the Mac can't be reached: the
 * kept list, or null without one. When it refuses this list, the kept copy goes too: `[]`.
 */
export async function refreshPhoneCommands(cli: Cli, projectPath: string | null | undefined): Promise<CommandEntry[] | null> {
  const name = listName(cli, projectPath);
  const asked = listsEpoch();
  let refused = false;
  const entries = await fetchCommandIndex(cli, projectPath, (status) => {
    refused = status === 401 ? signedOut() : true;
    if (status !== 401) dropList(name);
  });
  if (entries.length === 0) return refused ? [] : keptCommands(cli, projectPath);
  if (saved.has(entries) || asked !== listsEpoch()) return entries;
  saved.add(entries);
  // File paths stay off the phone's storage: no phone screen shows them.
  saveList(name, entries.map((e) => ({ ...e, sourcePath: undefined })));
  return entries;
}
