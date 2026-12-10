import { describe, it, expect } from 'vitest';
import { filesOf, insertFilePaths, sortComposerFiles } from './composerFiles';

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

describe('insertFilePaths', () => {
  const A = '/tmp/claude-terminal-files-501/1-a/spec.pdf';
  const B = '/tmp/claude-terminal-files-501/2-b/notes.md';

  it('puts the paths at the caret, like a paste into the terminal, with the caret after them', () => {
    expect(insertFilePaths('review and fix', [A], { start: 7, end: 7 })).toEqual({ text: `review ${A} and fix`, caret: 7 + A.length });
  });

  it('adds a space only where the paths would touch a word', () => {
    expect(insertFilePaths('reviewit', [A], { start: 6, end: 6 }).text).toBe(`review ${A} it`);
    expect(insertFilePaths('look ', [A], { start: 5, end: 5 }).text).toBe(`look ${A}`);
    expect(insertFilePaths('fix', [A], { start: 0, end: 0 })).toEqual({ text: `${A} fix`, caret: A.length });
    expect(insertFilePaths('', [A], { start: 0, end: 0 })).toEqual({ text: A, caret: A.length });
  });

  it('joins several files with one space, as the terminal does', () => {
    expect(insertFilePaths('see  now', [A, B], { start: 4, end: 4 }).text).toBe(`see ${A} ${B} now`);
  });

  it('replaces a selection, as a paste would', () => {
    expect(insertFilePaths('read THIS please', [A], { start: 5, end: 9 }).text).toBe(`read ${A} please`);
  });

  it('with no caret (the box was not focused, or the draft changed during the upload) appends at the end', () => {
    expect(insertFilePaths('look at  ', [A, B], null)).toEqual({ text: `look at ${A} ${B}`, caret: `look at ${A} ${B}`.length });
    expect(insertFilePaths('', [A], null).text).toBe(A);
  });

  it('a caret past the end, or no paths, is safe', () => {
    expect(insertFilePaths('hi', [A], { start: 99, end: 99 }).text).toBe(`hi ${A}`);
    expect(insertFilePaths('hi', [], { start: 1, end: 1 })).toEqual({ text: 'hi', caret: 1 });
  });
});
