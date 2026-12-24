import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGY_MODEL_RETRY_MS, agyModelOnScreen, getAgyModels, parseAgyModels, resetAgyModelsForTests } from '../server/agyModelCatalog.js';
import { agySlug, splitAgySlug } from '../src/lib/agentModels.js';
import { agentModelReading } from '../server/sessionRuntime.js';
import { formatModelLabel } from '../src/lib/modelLabel.js';

// `agy models`, 1.6.4 (Dec 25 2026).
const OUT = [
  'Fetching available models...',
  'gemini-helium-high\tGemini Helium (High)', 'gemini-helium-xhigh\tGemini Helium (XHigh)',
  'gemini-helium-medium\tGemini Helium (Medium)', 'gemini-helium-low\tGemini Helium (Low)',
  'gemini-4-hydrogen-high\tGemini Hydrogen (High)', 'gemini-4-hydrogen-low\tGemini Hydrogen (Low)',
  'my-model\tMine (beta)', 'bad slug; rm\tBad', '',
].join('\n');
const MODELS = [
  { id: 'gemini-helium', label: 'Gemini Helium', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen', efforts: ['low', 'high'] },
  { id: 'my-model', label: 'Mine (beta)', efforts: [] },
];

describe('agy models', () => {
  beforeEach(resetAgyModelsForTests);

  it('is one model per family, with its efforts', () => expect(parseAgyModels(OUT)).toEqual(MODELS));

  it('goes back to the slug agy takes', () => {
    expect(splitAgySlug('gemini-4-hydrogen-low')).toEqual({ model: 'gemini-4-hydrogen', effort: 'low' });
    expect(agySlug('gemini-4-hydrogen', 'low')).toBe('gemini-4-hydrogen-low');
    expect(agySlug('my-model', null)).toBe('my-model');
  });

  it('reads the running model off the bottom line only', () => {
    expect(agyModelOnScreen(['auto · Gemini Helium · high', '? for shortcuts      auto · Gemini Hydrogen · low', ''], MODELS))
      .toEqual({ model: 'gemini-4-hydrogen', effort: 'low' });
    expect(agyModelOnScreen(['auto · Gemini Hydrogen · low', '> typing'], MODELS)).toBeNull();
    expect(agyModelOnScreen([], MODELS)).toBeNull();
  });

  it('asks once for several readers, and keeps the list', async () => {
    const query = vi.fn(async () => OUT);
    await Promise.all([getAgyModels(query), getAgyModels(query)]);
    expect(await getAgyModels(query)).toEqual(MODELS);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('asks again after a failure, but not at once', async () => {
    vi.useFakeTimers();
    try {
      await expect(getAgyModels(async () => 'signed out')).rejects.toThrow();
      await expect(getAgyModels(async () => OUT)).rejects.toThrow();
      vi.advanceTimersByTime(AGY_MODEL_RETRY_MS);
      expect(await getAgyModels(async () => OUT)).toEqual(MODELS);
    } finally { vi.useRealTimers(); }
  });
});

describe('the model in a hook', () => {
  it('is read from Antigravity and OpenCode only', () => {
    expect(agentModelReading({ cli_source: 'antigravity', model: 'gemini-helium-high' }, 5)).toEqual({ model: 'gemini-helium', effort: 'high', modelAt: 5, effortAt: 5 });
    expect(agentModelReading({ cli_source: 'opencode', model: 'x', model_ref: 'google-vertex/opus@default', model_effort: 'max' }, 5))
      .toEqual({ model: 'google-vertex/opus@default', effort: 'max', modelAt: 5, effortAt: 5 });
    expect(agentModelReading({ cli_source: 'opencode', model_ref: 'a/b', model_effort: 'x y' }, 5)).toMatchObject({ effort: null });
    expect(agentModelReading({ cli_source: 'opencode', model: 'only-an-id' })).toBeNull();
    expect(agentModelReading({ cli_source: 'claude', model: 'opus' })).toBeNull();
    expect(agentModelReading({ cli_source: 'antigravity', model: '<b>x</b>' })).toBeNull();
  });

  it('has a name people know', () => {
    expect(formatModelLabel('google-vertex/claude-opus-5-5@default')).toBe('Opus 5.5');
    expect(formatModelLabel('gemini-4-carbon')).toBe('Gemini 4 Carbon');
    expect(formatModelLabel('gpt-5.5')).toBe('gpt-5.5');
  });
});
