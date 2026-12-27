/**
 * phoneLibraryCache.ts — Resources → Library's last list, kept on the phone (Dec 27 2026).
 *
 * Only what the list draws, filters and searches, a row per resource: a Mac with 2 000 resources sends 1.4 million
 * characters, more than one kept list may take (phoneListCache.ts). The rest (hashes, repository, findings, sizes)
 * comes back empty, so a kept list is for the Library's rows only, until the Mac's answer replaces it.
 */
import { z } from 'zod';
import { RESOURCE_TYPES } from '@/types/resources';
import type { PhoneLibrary } from '@/types/phoneResources';
import { dropList, listsEpoch, readList, saveList } from '@/lib/phoneListCache';

const NAME = 'library';
/** A row shows one line of the description. */
export const KEPT_DESCRIPTION_CHARS = 140;

const text = z.string().max(4096);
const RowSchema = z.tuple([
  z.string().max(64), z.enum(RESOURCE_TYPES), z.enum(['claude', 'codex', 'shared']), z.enum(['global', 'project']),
  z.enum(['user', 'plugin', 'system', 'synced', 'linked']), z.enum(['markdown', 'config', 'script', 'text', 'policy']),
  text, text, text, text, text,
]);
const UsageSchema = z.object({
  typed: z.number(), agent: z.number(), lastAt: z.number(), tokens: z.array(text), sharedWith: z.number().optional(),
});
const KeptSchema = z.object({
  scannedAt: z.number().nullable(),
  rows: z.array(RowSchema).min(1),
  projects: z.array(z.object({ id: text, name: text, path: text })),
  usage: z.object({ windowDays: z.number(), scope: z.enum(['all', 'shared']), byId: z.record(z.string(), UsageSchema) }).nullable(),
});

export function keepPhoneLibrary(library: PhoneLibrary, asked: number = listsEpoch()): void {
  if (asked !== listsEpoch()) return;
  if (library.resources.length === 0) {
    dropList(NAME);
    return;
  }
  const rows: z.infer<typeof RowSchema>[] = library.resources.map((r) => [
    r.id, r.type, r.agent, r.scope, r.origin, r.format, r.name, (r.description ?? '').slice(0, KEPT_DESCRIPTION_CHARS), r.path,
    r.projectId ?? '', r.pluginName ?? '',
  ]);
  saveList(NAME, { scannedAt: library.scannedAt, rows, projects: library.projects, usage: library.usage });
}

export function keptPhoneLibrary(): PhoneLibrary | null {
  return readList(NAME, (data) => {
    const parsed = KeptSchema.safeParse(data);
    if (!parsed.success) return null;
    const { rows, ...rest } = parsed.data;
    return {
      ...rest,
      state: 'ready',
      resources: rows.map(([id, type, agent, scope, origin, format, name, description, path, projectId, pluginName]) => ({
        id, type, agent, scope, origin, format, name, path,
        ...(description ? { description } : {}),
        ...(projectId ? { projectId } : {}),
        ...(pluginName ? { pluginName } : {}),
        fileCount: 1, bytes: 0, mtimeMs: 0, repo: { status: 'not-tracked' as const }, variantIds: [], findingCodes: [],
      })),
    };
  });
}

export const dropPhoneLibrary = (): void => dropList(NAME);
