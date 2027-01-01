import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { queueEntries } from '../../server/voice/queueRows.js';
import type { CallAttachment } from '../../server/voice/callAttach.js';

describe('queueEntries: a call’s rows as queue prompts', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'queue-rows-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, kind: CallAttachment['kind'], bytes = 4): CallAttachment => {
    const path = join(dir, name);
    writeFileSync(path, Buffer.alloc(bytes, 1));
    return { id: name, kind, name, path };
  };

  it('a picture goes along with its own row; another file and a skill are written in the text', () => {
    const [blue, plan] = queueEntries([
      { id: 'a', text: 'Make it blue', files: [file('shot.png', 'photo')] },
      { id: 'b', text: 'follow this', files: [file('plan.pdf', 'file'), { id: 's', kind: 'skill', name: '/rar' }] },
    ]);
    expect(blue).toEqual({ text: 'Make it blue', images: [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AQEBAQ==' }] });
    expect(plan).toEqual({ text: `/rar follow this (With it: file plan.pdf at ${join(dir, 'plan.pdf')})`, images: [] });
  });

  it('no more pictures on one prompt than the queue sends; the rest by path', () => {
    const files = Array.from({ length: 12 }, (_, i) => file(`p${i}.png`, 'photo'));
    const [entry] = queueEntries([{ id: 'a', text: 'look', files }]);
    expect(entry.images).toHaveLength(10);
    expect(entry.text).toContain('photo p11.png at ');
  });

  it('a picture too large for a queue, or gone, is named by its path, never dropped', () => {
    const gone: CallAttachment = { id: 'g', kind: 'photo', name: 'gone.png', path: join(dir, 'gone.png') };
    const [entry] = queueEntries([{ id: 'a', text: 'look', files: [file('big.png', 'photo', 3 * 1024 * 1024 + 1), gone] }]);
    expect(entry.images).toEqual([]);
    expect(entry.text).toContain('photo big.png at ');
    expect(entry.text).toContain('photo gone.png at ');
  });
});
