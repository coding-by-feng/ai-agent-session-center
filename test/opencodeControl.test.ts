/**
 * The two ends of OpenCode's model switch together: server/opencodeControl.ts asks through a folder, and the plugin's
 * own watchControl answers from a fake OpenCode `ctx` shaped like 2.3.2's (probed Dec 25 2026).
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askOpencode, opencodeModelsFrom } from '../server/opencodeControl.js';
// @ts-expect-error plain JS module shipped to OpenCode as-is
import { ownControlDir, watchControl } from '../hooks/opencode-plugin/server.js';

const SES = 'ses_d578d07b5ffej4XvariSmIgSrn';
const variants = (...ids: string[]) => ids.map((id) => ({ id, settings: {} }));
let root: string;
let dir: string;
let stop: () => void = () => {};
let switchModel: ReturnType<typeof vi.fn>;
let onSwitched: ReturnType<typeof vi.fn>;

const ctx = () => ({
  model: { list: async () => ({ data: [
    { id: 'opus@default', providerID: 'google-vertex', name: 'Opus', enabled: true, variants: variants('max', 'low', 'high') },
    { id: 'codestral-2', providerID: 'google-vertex', name: 'Codestral 2', enabled: true, variants: [] },
    { id: 'off', providerID: 'x', name: 'Off', enabled: false, variants: [] },
  ] }) },
  session: { get: async () => ({ model: { id: 'opus@default', providerID: 'google-vertex', variant: 'high' } }), switchModel },
});
const start = () => { stop = watchControl({ ctx: ctx(), terminalId: 'term-1', dir, pollMs: 10, onSwitched }); };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oc-control-'));
  dir = join(root, 'opencode-control');
  switchModel = vi.fn(async () => undefined);
  onSwitched = vi.fn();
});
afterEach(() => { stop(); stop = () => {}; rmSync(root, { recursive: true, force: true }); });

describe('asking a running OpenCode', () => {
  it('lists the enabled models with their efforts weakest first, and what the session runs', async () => {
    start();
    const answer = await askOpencode('term-1', { op: 'list', sessionID: SES }, { dir });
    expect(opencodeModelsFrom(answer!)).toEqual({
      models: [
        { id: 'google-vertex/opus@default', label: 'Opus', provider: 'google-vertex', efforts: ['low', 'high', 'max'] },
        { id: 'google-vertex/codestral-2', label: 'Codestral 2', provider: 'google-vertex', efforts: [] },
      ],
      current: { model: 'google-vertex/opus@default', effort: 'high' },
    });
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([
    ['low', { providerID: 'google-vertex', id: 'opus@default', variant: 'low' }],
    // OpenCode keeps the last model's variant when none is named.
    [null, { providerID: 'google-vertex', id: 'opus@default', variant: 'default' }],
  ])('switches at effort %s', async (effort, model) => {
    start();
    const answer = await askOpencode('term-1', { op: 'switch', sessionID: SES, model: 'google-vertex/opus@default', effort }, { dir });
    expect(answer?.ok).toBe(true);
    expect(switchModel).toHaveBeenCalledWith({ sessionID: SES, model });
    expect(onSwitched).toHaveBeenCalledWith(SES, model);
  });

  it.each([
    ['a model it does not have', { model: 'x/nope', effort: null }, 'unknown_model'],
    ['a disabled model', { model: 'x/off', effort: null }, 'unknown_model'],
    ['an effort the model does not take', { model: 'google-vertex/codestral-2', effort: 'high' }, 'unknown_effort'],
    ['no real session', { model: 'google-vertex/opus@default', effort: null, sessionID: 'term-1' }, 'no_session'],
  ])('refuses %s', async (_label, over, code) => {
    start();
    const answer = await askOpencode('term-1', { op: 'switch', sessionID: SES, ...over }, { dir });
    expect(answer).toMatchObject({ ok: false, code });
    expect(switchModel).not.toHaveBeenCalled();
  });

  it('switches nothing once the wait is nearly over', async () => {
    start();
    expect(await askOpencode('term-1', { op: 'switch', sessionID: SES, model: 'google-vertex/opus@default', effort: 'low' }, { dir, waitMs: 1_000 }))
      .toMatchObject({ ok: false, code: 'late' });
    expect(switchModel).not.toHaveBeenCalled();
  });

  it('gives up when nothing answers, and leaves no request for later', async () => {
    expect(await askOpencode('term-1', { op: 'list' }, { dir, waitMs: 250 })).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('never uses a folder others can write, or a link', async () => {
    mkdirSync(dir);
    chmodSync(dir, 0o777);
    expect(ownControlDir(dir)).toBe(false);
    expect(await askOpencode('term-1', { op: 'list' }, { dir, waitMs: 250 })).toBeNull();
    const link = join(root, 'link');
    symlinkSync(root, link);
    expect(ownControlDir(link)).toBe(false);
  });

  it('refuses a terminal id that is a path', async () => {
    expect(await askOpencode('../x', { op: 'list' }, { dir, waitMs: 250 })).toBeNull();
  });
});
