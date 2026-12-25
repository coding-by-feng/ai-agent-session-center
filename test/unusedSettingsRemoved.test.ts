// unusedSettingsRemoved.test.ts — settings nothing read were removed on Dec 26 2026: the API KEYS tab (Export wrote its
// two keys in plain text), HOOKS' queue switch and terminal theme, SOUND's toast and room-activity controls. This fails
// if one comes back. A saved value is still deleted on load, so the store names the keys once.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const STORE = 'src/stores/settingsStore.ts';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('the unused settings stay removed', () => {
  it('no code names them but the list that deletes a saved one', () => {
    const re = /\b(anthropicApiKey|openaiApiKey|autoSendQueue|defaultTerminalTheme|toastEnabled|soundActions|movementActions|labelAlarms|roomSounds|roomVolume|muteApproval|muteInput)\b/g;
    const named = sources(join(ROOT, 'src')).flatMap((path) => {
      const found = readFileSync(path, 'utf8').match(re);
      return found ? [[path.replace(`${ROOT}/`, ''), [...new Set(found)].length === found.length] as const] : [];
    });
    // Once each, in the store's lists.
    expect(named).toEqual([[STORE, true]]);
  });

  it('the API KEYS tab is gone', () => {
    expect(existsSync(join(ROOT, 'src/components/settings/ApiKeySettings.tsx'))).toBe(false);
    expect(readFileSync(join(ROOT, 'src/components/settings/SettingsPanel.tsx'), 'utf8')).not.toMatch(/apikeys/i);
  });
});
