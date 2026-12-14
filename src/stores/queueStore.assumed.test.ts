import { expect, it, vi } from 'vitest';
import { DEFAULT_AUTOMATION } from './queueStore';

// queue_get tells a central what a window does with no stored automation: it must say what the window really does.
it('queue_get’s assumed automation is the window’s default', async () => {
  vi.resetModules();
  const { ASSUMED_AUTOMATION } = await import('../../server/mcp/tools/queue.js');
  const { assumed, ...flags } = ASSUMED_AUTOMATION;
  expect(assumed).toBe(true);
  expect(DEFAULT_AUTOMATION).toMatchObject(flags);
});
