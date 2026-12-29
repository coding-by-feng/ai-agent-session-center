import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useSettingsStore, CLI_SOUND_PROFILES, DEFAULT_AMBIENT_SETTINGS, REMOVED_SETTING_KEYS, fullCliActions } from './settingsStore';
import { db } from '@/lib/db';

const defaultPerCli = {
  claude: { ...CLI_SOUND_PROFILES.claude },
  codex: { ...CLI_SOUND_PROFILES.codex },
};

describe('settingsStore', () => {
  beforeEach(() => {
    // Reset to defaults
    useSettingsStore.setState({
      soundSettings: {
        enabled: true,
        volume: 0.5,
        perCli: { ...defaultPerCli },
      },
      ambientSettings: { ...DEFAULT_AMBIENT_SETTINGS },
      fontSize: 13,
      characterModel: 'Xbot',
      animationIntensity: 1,
      hookDensity: 'medium',
    });
  });

  describe('default values', () => {
    it('has correct defaults', () => {
      const state = useSettingsStore.getState();
      expect(state.fontSize).toBe(13);
      expect(state.characterModel).toBe('Xbot');
      expect(state.animationIntensity).toBe(1);
      expect(state.hookDensity).toBe('medium');
    });

    it('has correct sound defaults', () => {
      const { soundSettings } = useSettingsStore.getState();
      expect(soundSettings.enabled).toBe(true);
      expect(soundSettings.volume).toBe(0.5);
    });
  });

  describe('setFontSize', () => {
    it('updates font size', () => {
      useSettingsStore.getState().setFontSize(16);
      expect(useSettingsStore.getState().fontSize).toBe(16);
    });
  });

  describe('setCharacterModel', () => {
    it('updates character model', () => {
      useSettingsStore.getState().setCharacterModel('CustomBot');
      expect(useSettingsStore.getState().characterModel).toBe('CustomBot');
    });
  });

  it('has no scene-look setting: the diorama is the only look', () => {
    expect('sceneStyle' in useSettingsStore.getInitialState()).toBe(false);
    expect('setSceneStyle' in useSettingsStore.getState()).toBe(false);
  });

  describe('setAnimationIntensity', () => {
    it('updates animation intensity', () => {
      useSettingsStore.getState().setAnimationIntensity(0.5);
      expect(useSettingsStore.getState().animationIntensity).toBe(0.5);
    });
  });

  describe('setHookDensity', () => {
    it('updates hook density', () => {
      useSettingsStore.getState().setHookDensity('high');
      expect(useSettingsStore.getState().hookDensity).toBe('high');
    });

    it('supports all density levels', () => {
      for (const level of ['high', 'medium', 'low'] as const) {
        useSettingsStore.getState().setHookDensity(level);
        expect(useSettingsStore.getState().hookDensity).toBe(level);
      }
    });
  });

  describe('updateSoundSettings', () => {
    it('updates partial sound settings immutably', () => {
      useSettingsStore.getState().updateSoundSettings({ volume: 0.8 });
      const { soundSettings } = useSettingsStore.getState();
      expect(soundSettings.volume).toBe(0.8);
      expect(soundSettings.enabled).toBe(true); // unchanged
    });

    it('can disable sound', () => {
      useSettingsStore.getState().updateSoundSettings({ enabled: false });
      expect(useSettingsStore.getState().soundSettings.enabled).toBe(false);
    });
  });

  describe('loadFromDb', () => {
    it('merges partial state from DB', () => {
      useSettingsStore.getState().loadFromDb({ fontSize: 16 });
      const state = useSettingsStore.getState();
      expect(state.fontSize).toBe(16);
      expect(state.characterModel).toBe('Xbot'); // unchanged
    });

    // Dec 26 2026: settings nothing read, the two API keys above all.
    it('deletes the removed settings from storage, and the removed parts of the sound settings', () => {
      const bulkDelete = vi.spyOn(db.settings, 'bulkDelete').mockResolvedValue(undefined as never);
      useSettingsStore.getState().loadFromDb({
        fontSize: 15, anthropicApiKey: 'sk-ant-x', openaiApiKey: 'sk-x', autoSendQueue: true, toastEnabled: false,
        ambientSettings: { ...DEFAULT_AMBIENT_SETTINGS, volume: 0.9, roomSounds: true, roomVolume: 1 },
      } as never);
      expect(bulkDelete).toHaveBeenCalledWith(['anthropicApiKey', 'openaiApiKey', 'autoSendQueue', 'toastEnabled']);
      const state = useSettingsStore.getState();
      for (const key of REMOVED_SETTING_KEYS) expect(key in state, key).toBe(false);
      expect(state.ambientSettings).toEqual({ ...DEFAULT_AMBIENT_SETTINGS, volume: 0.9 });
      bulkDelete.mockRestore();
    });

    // Dec 15 2026: Cloud Voice was removed; its saved key and choices are deleted, never loaded.
    it('deletes the removed Cloud Voice settings from storage and keeps them out of the store', () => {
      const bulkDelete = vi.spyOn(db.settings, 'bulkDelete').mockResolvedValue(undefined as never);
      useSettingsStore.getState().loadFromDb({ fontSize: 15, googleTtsApiKey: 'AIza-secret', ttsEnabled: true, ttsVoiceEn: 'x' } as never);
      expect(bulkDelete).toHaveBeenCalledWith(['googleTtsApiKey', 'ttsEnabled', 'ttsVoiceEn']);
      const state = useSettingsStore.getState() as unknown as Record<string, unknown>;
      expect(state.googleTtsApiKey).toBeUndefined();
      expect(state.fontSize).toBe(15);
      bulkDelete.mockRestore();
    });
  });

  describe('per-CLI sound config', () => {
    it('has default per-CLI profiles', () => {
      const { soundSettings } = useSettingsStore.getState();
      expect(soundSettings.perCli.claude.enabled).toBe(true);
      expect(soundSettings.perCli.codex.enabled).toBe(true);
    });

    it('has distinct CLI volume defaults', () => {
      const { soundSettings } = useSettingsStore.getState();
      expect(soundSettings.perCli.claude.volume).toBe(0.7);
      expect(soundSettings.perCli.codex.volume).toBe(0.5);
    });

    it('is quiet by default — only high-signal events make a sound', () => {
      const { soundSettings } = useSettingsStore.getState();
      // High-signal, low-frequency events keep a sound out of the box…
      expect(soundSettings.perCli.claude.actions.approvalNeeded).toBe('alarm');
      expect(soundSettings.perCli.claude.actions.inputNeeded).toBe('chime');
      expect(soundSettings.perCli.claude.actions.alert).toBe('alarm');
      // taskComplete fires every turn, so 'quiet' uses a subtle blip (not fanfare).
      expect(soundSettings.perCli.claude.actions.taskComplete).toBe('blip');
      expect(soundSettings.perCli.codex.actions.taskComplete).toBe('blip');
      // …while per-tool chatter and session/subagent noise is silenced.
      expect(soundSettings.perCli.claude.actions.sessionStart).toBe('none');
      expect(soundSettings.perCli.claude.actions.toolRead).toBe('none');
      expect(soundSettings.perCli.codex.actions.subagentStart).toBe('none');
    });

    it('updateCliSoundConfig updates CLI volume immutably', () => {
      useSettingsStore.getState().updateCliSoundConfig('claude', { volume: 0.3 });
      const { soundSettings } = useSettingsStore.getState();
      expect(soundSettings.perCli.claude.volume).toBe(0.3);
      expect(soundSettings.perCli.claude.enabled).toBe(true); // unchanged
      expect(soundSettings.perCli.codex.volume).toBe(0.5); // other CLI unchanged
    });

    it('updateCliSoundConfig can disable a CLI', () => {
      useSettingsStore.getState().updateCliSoundConfig('codex', { enabled: false });
      expect(useSettingsStore.getState().soundSettings.perCli.codex.enabled).toBe(false);
    });

    it('setCliActionSound changes a single action sound', () => {
      useSettingsStore.getState().setCliActionSound('claude', 'sessionStart', 'buzz');
      const { soundSettings } = useSettingsStore.getState();
      expect(soundSettings.perCli.claude.actions.sessionStart).toBe('buzz');
      expect(soundSettings.perCli.claude.actions.approvalNeeded).toBe('alarm'); // other action unchanged
    });

    it('applyCliSoundPreset toggles between full and quiet profiles', () => {
      useSettingsStore.getState().applyCliSoundPreset('claude', 'full');
      let actions = useSettingsStore.getState().soundSettings.perCli.claude.actions;
      expect(actions.toolRead).toBe('click'); // per-tool sounds restored
      expect(actions.sessionStart).toBe('chime');

      useSettingsStore.getState().applyCliSoundPreset('claude', 'quiet');
      actions = useSettingsStore.getState().soundSettings.perCli.claude.actions;
      expect(actions.toolRead).toBe('none'); // chatter silenced again
      expect(actions.subagentStart).toBe('none');
      expect(actions.approvalNeeded).toBe('alarm'); // high-signal kept
    });
  });

  describe('the 3D office', () => {
    it('starts as the Studio, day or evening by the theme, festivals off', () => {
      useSettingsStore.setState({ officeStyle: 'diwali', officeTime: 'day', officeFestivals: true });
      useSettingsStore.getState().resetDefaults();
      expect(useSettingsStore.getState()).toMatchObject({ officeStyle: 'studio', officeTime: 'auto', officeFestivals: false });
    });

    it('keeps each choice on this computer', () => {
      const put = vi.spyOn(db.settings, 'put').mockResolvedValue('' as never);
      const store = useSettingsStore.getState();
      store.setOfficeStyle('aotearoa');
      store.setOfficeTime('evening');
      store.setOfficeFestivals(true);
      const saved = Object.fromEntries(put.mock.calls.map(([row]) => [row.key, row.value]));
      expect(saved).toEqual({ officeStyle: 'aotearoa', officeTime: 'evening', officeFestivals: true });
      put.mockRestore();
      useSettingsStore.getState().resetDefaults();
      useSettingsStore.getState().loadFromDb(saved);
      expect(useSettingsStore.getState()).toMatchObject(saved);
    });
  });

  describe('ambient settings', () => {
    it('has correct ambient defaults', () => {
      const { ambientSettings } = useSettingsStore.getState();
      expect(ambientSettings.enabled).toBe(false);
      expect(ambientSettings.volume).toBe(0.3);
      expect(ambientSettings.preset).toBe('off');
    });

    it('updateAmbientSettings updates preset immutably', () => {
      useSettingsStore.getState().updateAmbientSettings({ preset: 'rain' });
      const { ambientSettings } = useSettingsStore.getState();
      expect(ambientSettings.preset).toBe('rain');
      expect(ambientSettings.enabled).toBe(false); // unchanged
    });

    it('updateAmbientSettings can enable and set volume', () => {
      useSettingsStore.getState().updateAmbientSettings({ enabled: true, volume: 0.6 });
      const { ambientSettings } = useSettingsStore.getState();
      expect(ambientSettings.enabled).toBe(true);
      expect(ambientSettings.volume).toBe(0.6);
    });
  });

  describe('quiet-by-default migration', () => {
    function loudPerCli() {
      return {
        claude: { enabled: true, volume: 0.7, actions: fullCliActions('claude') },
        codex: { enabled: true, volume: 0.5, actions: fullCliActions('codex') },
      };
    }

    it('quiets untouched loud profiles and stamps the schema version', () => {
      useSettingsStore.getState().loadFromDb({
        soundSettings: { enabled: true, volume: 0.5, perCli: loudPerCli() },
      });
      const perCli = useSettingsStore.getState().soundSettings.perCli;
      expect(perCli.claude.actions.toolRead).toBe('none'); // per-tool chatter silenced
      expect(perCli.claude.actions.taskComplete).toBe('blip'); // subtle done cue
      expect(perCli.claude.actions.approvalNeeded).toBe('alarm'); // high-signal kept
      expect(useSettingsStore.getState().settingsSchemaVersion).toBe(1);
    });

    it('preserves a customized profile — only untouched ones are quieted', () => {
      const perCliIn = loudPerCli();
      perCliIn.claude.actions = { ...fullCliActions('claude'), toolRead: 'warble' };
      useSettingsStore.getState().loadFromDb({
        soundSettings: { enabled: true, volume: 0.5, perCli: perCliIn },
      });
      const perCli = useSettingsStore.getState().soundSettings.perCli;
      expect(perCli.claude.actions.toolRead).toBe('warble'); // user customization respected
    });

    it('does not re-quiet a user already on the current schema version', () => {
      useSettingsStore.getState().loadFromDb({
        settingsSchemaVersion: 1,
        soundSettings: { enabled: true, volume: 0.5, perCli: loudPerCli() },
      });
      // Already migrated → a deliberate loud choice is respected, not re-quieted.
      expect(useSettingsStore.getState().soundSettings.perCli.claude.actions.toolRead).toBe('click');
    });
  });
});
