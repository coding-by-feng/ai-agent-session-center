import { describe, expect, it } from 'vitest';
import { joinQueues } from './queueJoin';

const item = (id: number, text = `prompt ${id}`) => ({ id, text, position: 0 });

describe('joinQueues', () => {
  it('keeps every prompt: the ones there first, then the ones that came along', () => {
    expect(joinQueues([item(1), item(2)], [item(3)]).map((i) => [i.id, i.position])).toEqual([[1, 0], [2, 1], [3, 2]]);
    expect(joinQueues([], [item(3)])).toEqual([item(3)]);
    expect(joinQueues([item(1)], [])).toEqual([item(1)]);
  });

  it('a prompt in both is there once, as the card in use has it', () => {
    expect(joinQueues([item(1), item(2, 'old words')], [item(2, 'new words'), item(3)]).map((i) => i.text)).toEqual(['prompt 1', 'new words', 'prompt 3']);
  });

  it('leaves alone what it can’t read', () => {
    expect(joinQueues<unknown>(['x', { text: 'no id' }], [null, { text: 'no id' }])).toEqual(['x', { text: 'no id', position: 1 }, null, { text: 'no id', position: 3 }]);
  });
});
