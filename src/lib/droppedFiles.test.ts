// What a drop holds (Dec 9 2026): a dropped folder is walked and keeps its tree; plain files have no group.
import { describe, expect, it } from 'vitest';
import { collectDropped, groupName, joinRel } from './droppedFiles';

const fileEntry = (name: string) => ({ isFile: true, isDirectory: false, name, file: (ok: (f: File) => void) => ok(new File([name], name)) });
function dirEntry(name: string, children: unknown[]) {
  return {
    isFile: false, isDirectory: true, name,
    createReader: () => {
      let given = false;
      return { readEntries: (ok: (b: unknown[]) => void) => { const batch = given ? [] : children; given = true; ok(batch); } };
    },
  };
}
const transfer = (entries: unknown[], files: File[] = []) => ({
  items: entries.map((e) => ({ kind: 'file', webkitGetAsEntry: () => e })),
  files,
}) as unknown as DataTransfer;

describe('droppedFiles', () => {
  it('joinRel', () => {
    expect(joinRel('/', 'a')).toBe('/a');
    expect(joinRel('/docs/', 'a')).toBe('/docs/a');
  });

  it('walks a dropped folder under the target, its files sharing one group', async () => {
    const out = await collectDropped(transfer([
      dirEntry('data', [fileEntry('1.csv'), dirEntry('raw', [fileEntry('x.bin')])]),
      fileEntry('note.md'),
    ]), '/in');
    expect(out.map((i) => i.relPath)).toEqual(['/in/data/1.csv', '/in/data/raw/x.bin', '/in/note.md']);
    expect(groupName(out[0].group!)).toBe('data');
    expect(out[1].group).toBe(out[0].group);
    expect(out[2].group).toBeNull();
  });

  it('without entries (a paste, an old browser) it takes the plain file list', async () => {
    const f = new File(['x'], 'a.png');
    const out = await collectDropped({ items: [], files: [f] } as unknown as DataTransfer, '/');
    expect(out).toEqual([{ file: f, relPath: '/a.png', group: null }]);
  });
});
