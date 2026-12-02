// The images behind Claude's `[Image #N]`, read from the files Claude itself keeps (Dec 2 2026).
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readClaudeImage } from '../server/claudeImageCache.js';

const ID = '91a2bf19-7543-4c89-83f3-4e7f6e44c8d3';
let root: string;
let images: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aasc-imgcache-'));
  images = join(root, '-Users-me-proj', ID, 'images');
  mkdirSync(images, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('readClaudeImage', () => {
  it('reads #N of this conversation, whichever project folder holds it', async () => {
    writeFileSync(join(images, '2.png'), 'two');
    mkdirSync(join(root, 'other', 'x', 'images'), { recursive: true });
    writeFileSync(join(root, 'other', 'x', 'images', '2.png'), 'not mine');
    expect(await readClaudeImage(ID, 2, root)).toEqual({ name: '2.png', dataUrl: `data:image/png;base64,${Buffer.from('two').toString('base64')}` });
  });

  it('takes the newest when #N was kept under two types', async () => {
    writeFileSync(join(images, '1.png'), 'old');
    utimesSync(join(images, '1.png'), 1, 1);
    writeFileSync(join(images, '1.jpeg'), 'new');
    expect((await readClaudeImage(ID, 1, root))?.name).toBe('1.jpeg');
  });

  it('is null for a missing image, conversation or root, and for an id that is a path', async () => {
    writeFileSync(join(images, '1.png'), 'x');
    expect(await readClaudeImage(ID, 9, root)).toBeNull();
    expect(await readClaudeImage('term-1', 1, root)).toBeNull();
    expect(await readClaudeImage(ID, 1, join(root, 'gone'))).toBeNull();
    expect(await readClaudeImage(`../-Users-me-proj/${ID}`, 1, root)).toBeNull();
  });

  it('never follows a link, nor reads a file over the cap', async () => {
    writeFileSync(join(root, 'secret.png'), 'secret');
    symlinkSync(join(root, 'secret.png'), join(images, '3.png'));
    expect(await readClaudeImage(ID, 3, root)).toBeNull();
    writeFileSync(join(images, '4.png'), Buffer.alloc(6 * 1024 * 1024 + 1));
    expect(await readClaudeImage(ID, 4, root)).toBeNull();
  });

  it('never follows a linked folder either', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'aasc-outside-'));
    mkdirSync(join(outside, 'images'));
    writeFileSync(join(outside, 'images', '1.png'), 'x');
    const id = '00000000-7543-4c89-83f3-4e7f6e44c8d3';
    symlinkSync(outside, join(root, '-Users-me-proj', id));
    expect(await readClaudeImage(id, 1, root)).toBeNull();
    rmSync(outside, { recursive: true });
  });
});
