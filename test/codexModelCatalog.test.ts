import { describe, expect, it } from 'vitest';
import { normalizeCodexModelList } from '../server/codexModelCatalog.js';

describe('normalizeCodexModelList', () => {
  it('preserves official order and maps picker fields', () => {
    expect(normalizeCodexModelList({
      data: [
        {
          id: 'gpt-newest',
          displayName: 'GPT Newest',
          description: 'Current default.',
          hidden: false,
          isDefault: true,
        },
        {
          id: 'gpt-fast',
          displayName: 'GPT Fast',
          description: 'Fast model.',
          hidden: false,
          isDefault: false,
        },
      ],
    })).toEqual([
      {
        id: 'gpt-newest',
        displayName: 'GPT Newest',
        description: 'Current default.',
        isDefault: true,
      },
      {
        id: 'gpt-fast',
        displayName: 'GPT Fast',
        description: 'Fast model.',
        isDefault: false,
      },
    ]);
  });

  it('excludes hidden, duplicate, and shell-unsafe model ids', () => {
    expect(normalizeCodexModelList({
      data: [
        { id: 'visible', displayName: '', hidden: false },
        { id: 'visible', displayName: 'Duplicate', hidden: false },
        { id: 'hidden', displayName: 'Hidden', hidden: true },
        { id: 'unsafe model;rm', displayName: 'Unsafe', hidden: false },
        null,
      ],
    })).toEqual([
      {
        id: 'visible',
        displayName: 'visible',
        description: '',
        isDefault: false,
      },
    ]);
  });

  it('returns an empty list for malformed responses', () => {
    expect(normalizeCodexModelList(null)).toEqual([]);
    expect(normalizeCodexModelList({ data: 'not-an-array' })).toEqual([]);
  });
});

describe('normalizeCodexModelList: reasoning efforts (Dec 10 2026)', () => {
  it('keeps each model’s own effort levels, descriptions and default, in Codex’s order', () => {
    const [model] = normalizeCodexModelList({
      data: [{
        id: 'gpt-new', displayName: 'GPT New', hidden: false,
        supportedReasoningEfforts: [
          { reasoningEffort: 'low', description: 'Fast responses' },
          { reasoningEffort: 'ultra', description: 'Maximum reasoning with delegation' },
        ],
        defaultReasoningEffort: 'low',
      }],
    });
    expect(model.efforts).toEqual([
      { id: 'low', description: 'Fast responses' },
      { id: 'ultra', description: 'Maximum reasoning with delegation' },
    ]);
    expect(model.defaultEffort).toBe('low');
  });

  it('drops unsafe or duplicate levels and a default the model does not list', () => {
    const [model] = normalizeCodexModelList({
      data: [{
        id: 'gpt-new', hidden: false,
        supportedReasoningEfforts: [
          { reasoningEffort: 'high' }, { reasoningEffort: 'high' }, { reasoningEffort: 'x; rm -rf' }, 'medium', null,
        ],
        defaultReasoningEffort: 'medium',
      }],
    });
    expect(model.efforts).toEqual([{ id: 'high', description: '' }]);
    expect(model.defaultEffort).toBeUndefined();
  });

  it('leaves both fields off when Codex sends no levels (an older Codex)', () => {
    const [model] = normalizeCodexModelList({ data: [{ id: 'gpt-old', hidden: false }] });
    expect(model).not.toHaveProperty('efforts');
    expect(model).not.toHaveProperty('defaultEffort');
  });
});
