import { describe, it, expect } from 'vitest';
import { filesOf, sortComposerFiles, withFilePaths } from './composerFiles';

const file = (name: string, type: string) => new File(['x'], name, { type });

describe('sortComposerFiles', () => {
  it('keeps photos and videos as attachments and sends other files by path', () => {
    const png = file('a.png', 'image/png');
    const mov = file('b.mov', 'video/quicktime');
    const pdf = file('c.pdf', 'application/pdf');
    const ts = file('d.ts', '');
    expect(sortComposerFiles([png, mov, pdf, ts])).toEqual({ media: [png, mov], other: [pdf, ts] });
  });
});

describe('filesOf', () => {
  it('reads files, or file items, and nothing from a text paste', () => {
    const png = file('a.png', 'image/png');
    expect(filesOf({ files: [png], items: [] } as unknown as DataTransfer)).toEqual([png]);
    const items = [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => png }];
    expect(filesOf({ files: [], items } as unknown as DataTransfer)).toEqual([png]);
    expect(filesOf({ files: [], items: [{ kind: 'string', getAsFile: () => null }] } as unknown as DataTransfer)).toEqual([]);
    expect(filesOf(null)).toEqual([]);
  });
});

describe('withFilePaths', () => {
  it('appends paths, quoting one with a space', () => {
    expect(withFilePaths('look at ', ['/tmp/a.pdf', '/tmp/my file.txt'])).toBe('look at /tmp/a.pdf "/tmp/my file.txt"');
    expect(withFilePaths('', ['/tmp/a.pdf'])).toBe('/tmp/a.pdf');
    expect(withFilePaths('hi', [])).toBe('hi');
  });
});
