// A first run marks itself, so the next start doesn't read this run's AI popups as an older version's.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { put } = vi.hoisted(() => ({ put: vi.fn(async () => undefined) }));
vi.mock('@/lib/db', () => ({ db: { settings: { toArray: vi.fn(async () => []), put } } }));
vi.mock('@/lib/soundEngine', () => ({ soundEngine: { setVolume: vi.fn(), isUnlocked: vi.fn(() => true), unlock: vi.fn() } }));

import { useSettingsInit } from './useSettingsInit';

describe('useSettingsInit on a first run', () => {
  it('saves that the answer languages follow the system', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    renderHook(() => useSettingsInit());
    await waitFor(() => expect(put).toHaveBeenCalledWith(expect.objectContaining({ key: 'answerLanguages', value: '[]' })));
    vi.unstubAllGlobals();
  });
});
