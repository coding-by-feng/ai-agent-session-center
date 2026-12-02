import { chmodSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../server/serverConfig.js', () => ({ config: { mcp: { maxLiveWorkers: 3 } } }));
import { createLimitsReader } from '../server/workerLimits.js';
import { idleWorkerMinutes, liveWorkerCap, totalWorkerCap, useLimitsFrom } from '../server/mcp/routerConfig.js';

const GLOBAL = { kind: 'global', scopeRef: null };
let dir: string;
let file: string;
let n = 0;
/** A save as AASC makes one: a new file renamed over the old. */
const save = (text: string) => {
  const temp = join(dir, `t${(n += 1)}`);
  writeFileSync(temp, text);
  renameSync(temp, file);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'limits-'));
  file = join(dir, 'server-config.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the worker limits apply without a restart', () => {
  it('reads each change, the room’s and the total too', () => {
    save(JSON.stringify({ mcp: { maxLiveWorkers: 4 } }));
    useLimitsFrom(createLimitsReader(file, undefined));
    expect(liveWorkerCap(GLOBAL, []).max).toBe(4);

    save(JSON.stringify({ mcp: { maxLiveWorkers: 9, roomMaxLiveWorkers: { r1: 12 }, maxLiveWorkersTotal: 50 } }));
    expect(liveWorkerCap(GLOBAL, []).max).toBe(9);
    expect(liveWorkerCap({ kind: 'room', scopeRef: 'r1' }, []).max).toBe(12);
    expect(totalWorkerCap()).toBe(50);

    save(JSON.stringify({ port: 1 }));
    expect([liveWorkerCap(GLOBAL, []).max, totalWorkerCap()]).toEqual([8, 40]);
  });

  it.each([['half written', '{"mcp":{"maxLive'], ['empty', ''], ['a list', '[]'], ['an mcp that is no object', '{"mcp":7}']])('%s: the last good limits stay', (_name, text) => {
    save(JSON.stringify({ mcp: { maxLiveWorkers: 4 } }));
    const read = createLimitsReader(file, undefined);
    expect(read()).toEqual({ maxLiveWorkers: 4 });
    save(text);
    expect(read()).toEqual({ maxLiveWorkers: 4 });
    expect(read()).toEqual({ maxLiveWorkers: 4 });
    save(JSON.stringify({ mcp: { maxLiveWorkers: 5 } }));
    expect(read()).toEqual({ maxLiveWorkers: 5 });
  });

  it('a read that failed is tried again, though the file did not change', () => {
    save(JSON.stringify({ mcp: { maxLiveWorkers: 4 } }));
    chmodSync(file, 0o000);
    const read = createLimitsReader(file, { maxLiveWorkers: 9 });
    expect(read()).toEqual({ maxLiveWorkers: 9 });
    chmodSync(file, 0o600);
    expect(read()).toEqual({ maxLiveWorkers: 4 });
  });

  it('a cap above 40 for one central raises the unset total with it', () => {
    expect(totalWorkerCap({ maxLiveWorkers: 45 })).toBe(45);
    expect(totalWorkerCap({ roomMaxLiveWorkers: { r1: 50 } })).toBe(50);
    expect(totalWorkerCap({ maxLiveWorkers: 45, maxLiveWorkersTotal: 10 })).toBe(10);
  });

  it('no file: what was loaded at start', () => {
    expect(createLimitsReader(file, { maxLiveWorkers: 6 })()).toEqual({ maxLiveWorkers: 6 });
  });

  it('nothing else in the file is live', () => {
    save(JSON.stringify({ mcp: { maxLiveWorkers: 4, enabled: true, idleWorkerMinutes: 1 } }));
    const read = createLimitsReader(file, undefined);
    expect(read()).toEqual({ maxLiveWorkers: 4 });
    useLimitsFrom(read);
    expect(idleWorkerMinutes()).toBe(30);
  });
});
