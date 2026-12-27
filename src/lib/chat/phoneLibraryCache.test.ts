import { beforeEach, describe, expect, it } from 'vitest';
import type { PhoneLibrary } from '@/types/phoneResources';
import type { ResourceSummary } from '@/types/resources';
import { MAX_LIST_CHARS, clearLists, listsEpoch } from '@/lib/phoneListCache';
import { KEPT_DESCRIPTION_CHARS, keepPhoneLibrary, keptPhoneLibrary } from './phoneLibraryCache';

const resource = (n: number, over: Partial<ResourceSummary> = {}): ResourceSummary => ({
  id: n.toString(16).padStart(16, '0'), name: `skill-number-${n}`, type: 'skill', agent: 'claude', scope: 'project', origin: 'user',
  format: 'markdown', path: `~/Documents/some/project/.claude/skills/skill-${n}/SKILL.md`, projectId: 'p1234567890',
  description: 'What it does and when to use it. '.repeat(8), hash: 'a'.repeat(64), fileCount: 3, bytes: 9000, mtimeMs: 1,
  repo: { status: 'not-tracked' }, variantIds: [], findingCodes: [], ...over,
});
const library = (resources: ResourceSummary[]): PhoneLibrary => ({
  state: 'ready', scannedAt: 5, resources, projects: [{ id: 'p1234567890', name: 'app', path: '~/app' }],
  usage: { windowDays: 90, scope: 'shared', byId: { [resource(1).id]: { typed: 2, agent: 1, lastAt: 3, tokens: ['/x'] } } },
});

beforeEach(() => localStorage.clear());

describe('phoneLibraryCache', () => {
  it('gives back what the list draws, filters and searches', () => {
    keepPhoneLibrary(library([resource(1), resource(2, { origin: 'plugin', pluginName: 'sp', projectId: undefined, description: undefined })]));
    const kept = keptPhoneLibrary();
    expect(kept).toMatchObject({ state: 'ready', scannedAt: 5, projects: library([]).projects, usage: library([]).usage });
    expect(kept?.resources[0]).toMatchObject({ name: 'skill-number-1', type: 'skill', agent: 'claude', scope: 'project', origin: 'user', projectId: 'p1234567890', path: resource(1).path });
    expect(kept?.resources[0].description).toHaveLength(KEPT_DESCRIPTION_CHARS);
    expect(kept?.resources[1]).toMatchObject({ pluginName: 'sp' });
    expect(kept?.resources[1]).not.toHaveProperty('description');
  });

  it('keeps a Library of 2 200 resources, whose full answer is over the limit', () => {
    const big = library(Array.from({ length: 2200 }, (_, i) => resource(i)));
    expect(JSON.stringify(big).length).toBeGreaterThan(MAX_LIST_CHARS);
    keepPhoneLibrary(big);
    expect(keptPhoneLibrary()?.resources).toHaveLength(2200);
  });

  it('keeps nothing asked for before a sign-out, and answers null for a broken copy', () => {
    const asked = listsEpoch();
    clearLists();
    keepPhoneLibrary(library([resource(1)]), asked);
    expect(keptPhoneLibrary()).toBeNull();
    localStorage.setItem('aasc.list.library', JSON.stringify({ at: Date.now(), data: { rows: [['x']] } }));
    expect(keptPhoneLibrary()).toBeNull();
  });
});
