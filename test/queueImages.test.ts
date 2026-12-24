// test/queueImages.test.ts — AASC-42: a phone names an uploaded queue image by its id (the
// file name POST /api/queue-images gave it), never by a path. Only a name of that exact shape,
// for a file that is still there, resolves; anything else is refused.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

import { isQueueImageId, queueImageId, resolveQueueImage, saveQueueImages, QUEUE_IMAGES_DIR } from '../server/queueImages.js';

let dir = '';

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'aasc42-images-'));
  writeFileSync(join(dir, 'queue-img-1760000000000-ab12cd.png'), 'PNG');
  mkdirSync(join(dir, 'queue-img-1760000000000-folder.png'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('queue image ids', () => {
  it('is the file name of a saved image', () => {
    expect(queueImageId(join(QUEUE_IMAGES_DIR, 'queue-img-1760000000000-ab12cd.jpg'))).toBe('queue-img-1760000000000-ab12cd.jpg');
  });

  it.each([
    'queue-img-1760000000000-ab12cd.png', 'queue-img-1-a.jpg', 'queue-img-1760000000000-zz9.webp',
  ])('accepts %s', (id) => {
    expect(isQueueImageId(id)).toBe(true);
  });

  it.each([
    '', '../queue-img-1-a.png', 'queue-img-1-a.png/../../etc/passwd', '/tmp/claude-queue-images/queue-img-1-a.png',
    'queue-img-1-a', 'queue-img-x-a.png', 'other-1-a.png', 'queue-img-1-a.png\n', 'queue-img-1-A B.png',
  ])('refuses %j', (id) => {
    expect(isQueueImageId(id)).toBe(false);
  });

  it('resolves an id to the file while it is still there', () => {
    expect(resolveQueueImage('queue-img-1760000000000-ab12cd.png', dir)).toBe(join(dir, 'queue-img-1760000000000-ab12cd.png'));
  });

  it('resolves nothing for a missing file, a folder or a malformed id', () => {
    expect(resolveQueueImage('queue-img-1760000000000-gone.png', dir)).toBeNull();
    expect(resolveQueueImage('queue-img-1760000000000-folder.png', dir)).toBeNull();
    expect(resolveQueueImage('../queue-img-1760000000000-ab12cd.png', dir)).toBeNull();
  });
});

describe('saving pictures for an agent to read', () => {
  const url = (type: string, text = 'pixels') => ({ dataUrl: `data:image/${type};base64,${Buffer.from(text).toString('base64')}` });

  it('writes each one, making the folder when it is missing', () => {
    const fresh = join(dir, 'not-there-yet', 'images');
    const [png, jpg, svg] = saveQueueImages([url('png', 'one'), url('jpeg', 'two'), url('svg+xml', 'three')], fresh);
    expect([png, jpg, svg].map((path) => dirname(path!))).toEqual([fresh, fresh, fresh]);
    expect([png, jpg, svg].map((path) => path!.split('.').pop())).toEqual(['png', 'jpg', 'svg']);
    expect(readFileSync(jpg!, 'utf8')).toBe('two');
    expect(isQueueImageId(queueImageId(svg!))).toBe(true);
  });

  it('says which ones it could not save, in their places', () => {
    const saved = saveQueueImages([
      { dataUrl: 'data:text/html;base64,QUJD' }, url('png'), { dataUrl: 'data:image/png;base64,' }, { dataUrl: 'not a picture' },
      null as never, { dataUrl: 5 } as never,
    ], dir);
    expect(saved.map((path) => path !== null)).toEqual([false, true, false, false, false, false]);
  });

  it('none when the folder can’t be made (a full or read-only disk)', () => {
    const file = join(dir, 'a-file');
    writeFileSync(file, 'x');
    expect(saveQueueImages([url('png')], join(file, 'images'))).toEqual([null]);
  });
});
