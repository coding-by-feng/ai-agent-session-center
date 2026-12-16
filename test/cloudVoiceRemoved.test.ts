// cloudVoiceRemoved.test.ts — Cloud Voice (Google text-to-speech) and every read-aloud surface were removed on
// Dec 15 2026. This fails if its routes, its phone permission, its modules or its saved settings come back.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { phoneRuleFor } from '../server/mobile/phoneProfile.js';

const ROOT = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('Cloud Voice stays removed', () => {
  const code = [...sources(join(ROOT, 'server')), ...sources(join(ROOT, 'src'))].map((p) => [p, readFileSync(p, 'utf8')] as const);

  it('no code names its API paths, in any spelling', () => {
    const hits = code.filter(([, text]) => /['"`/\\]api\\?\/tts\b|\/tts\/(synthesize|status)|tts\\?\/\(synthesize/.test(text)).map(([p]) => p);
    expect(hits).toEqual([]);
  });

  it('a phone gets no permission for it', () => {
    expect(phoneRuleFor('POST', '/tts/synthesize')).toBeNull();
    expect(phoneRuleFor('POST', '/tts/status')).toBeNull();
  });

  it('its modules are gone and nothing imports them', () => {
    for (const gone of ['server/ttsManager.ts', 'src/lib/ttsEngine.ts', 'src/lib/ttsVoices.ts', 'src/lib/speakable.ts', 'src/hooks/useReadAloud.ts']) {
      expect(existsSync(join(ROOT, gone)), gone).toBe(false);
    }
    const imports = code.filter(([, text]) => /ttsManager|ttsEngine|ttsVoices|useReadAloud|ReadAloudButton|SelectionReadAloud/.test(text)).map(([p]) => p);
    expect(imports).toEqual([]);
  });

  it('no setting keeps the Google key or the voice choices, except the list that deletes them', () => {
    const hits = code
      .filter(([, text]) => /googleTtsApiKey|ttsSpeakingRate|ttsVoiceEn|ttsVoiceZh/.test(text))
      .map(([p]) => p.replace(`${ROOT}/`, ''));
    expect(hits).toEqual(['src/stores/settingsStore.ts']);
    const store = readFileSync(join(ROOT, 'src/stores/settingsStore.ts'), 'utf8');
    expect(store.match(/googleTtsApiKey/g)).toHaveLength(1);
  });
});
