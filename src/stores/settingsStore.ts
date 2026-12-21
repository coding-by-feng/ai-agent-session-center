import { create } from 'zustand';
import { db } from '@/lib/db';
import type { BrowserSettings, SoundSettings, LabelAlarmSettings, AmbientSettings, CliSoundConfig } from '@/types';
import type { SoundAction, SoundName } from '@/lib/soundEngine';
import {
  DEFAULT_TERMINAL_REPLAY_BUFFER_BYTES,
  clampReplayBufferBytes,
  DEFAULT_TERMINAL_SCROLLBACK_LINES,
  clampScrollbackLines,
} from '@/types/terminal';

// ---------------------------------------------------------------------------
// Dashboard and phone themes in picker order
// ---------------------------------------------------------------------------

export type ThemeName =
  | 'command-center'
  | 'cyberpunk'
  | 'warm'
  | 'dracula'
  | 'solarized'
  | 'nord'
  | 'monokai'
  | 'light'
  | 'blonde'
  | 'blueprint'
  | 'aurora-glass'
  | 'cassette'
  | 'classic-mono'
  | 'windows-xp';

export interface ThemeDefinition {
  name: ThemeName;
  label: string;
  colors: [string, string, string];
}

export const THEMES: ThemeDefinition[] = [
  { name: 'command-center', label: 'Command Center', colors: ['#0d1017', '#65deff', '#ff9100'] },
  { name: 'cyberpunk', label: 'Cyberpunk', colors: ['#0d0221', '#ff00ff', '#00ffff'] },
  { name: 'warm', label: 'Warm', colors: ['#faf6f1', '#a32e1a', '#b87333'] },
  { name: 'dracula', label: 'Dracula', colors: ['#282a36', '#bd93f9', '#50fa7b'] },
  { name: 'solarized', label: 'Solarized', colors: ['#002b36', '#2aa198', '#cb4b16'] },
  { name: 'nord', label: 'Nord', colors: ['#2e3440', '#88c0d0', '#d08770'] },
  { name: 'monokai', label: 'Monokai', colors: ['#272822', '#66d9ef', '#f92672'] },
  { name: 'light', label: 'Light', colors: ['#f0f2f5', '#0ea5e9', '#3b82f6'] },
  { name: 'blonde', label: 'Blonde', colors: ['#fdf8ef', '#ca8a04', '#a16207'] },
  { name: 'windows-xp', label: 'Windows XP', colors: ['#ece9d8', '#0a5fd6', '#2e7d27'] },
  { name: 'blueprint', label: 'Blueprint', colors: ['#062958', '#d1ff52', '#63f4ff'] },
  { name: 'aurora-glass', label: 'Aurora Glass', colors: ['#101529', '#88ffe1', '#79f3ee'] },
  { name: 'cassette', label: 'Cassette Futurism', colors: ['#ebe1cb', '#913400', '#954000'] },
  { name: 'classic-mono', label: 'Classic Mono', colors: ['#f4f4f4', '#151515', '#222222'] },
];

// ---------------------------------------------------------------------------
// Per-CLI default sound profiles
// ---------------------------------------------------------------------------

// Every action silent. The quiet default and the "Quiet" preset are built by
// layering a small set of high-signal overrides on top of this.
const SILENT_ACTIONS: Record<SoundAction, SoundName> = {
  sessionStart: 'none',
  sessionEnd: 'none',
  promptSubmit: 'none',
  taskComplete: 'none',
  toolRead: 'none',
  toolWrite: 'none',
  toolEdit: 'none',
  toolBash: 'none',
  toolGrep: 'none',
  toolGlob: 'none',
  toolWebFetch: 'none',
  toolTask: 'none',
  toolOther: 'none',
  approvalNeeded: 'none',
  inputNeeded: 'none',
  alert: 'none',
  kill: 'none',
  archive: 'none',
  subagentStart: 'none',
  subagentStop: 'none',
};

// Quiet baseline: only the high-signal, low-frequency events make a sound out of
// the box (the ones that mean "the agent needs you" or "it's done"). Everything
// else — the per-tool chatter, session/prompt/subagent noise — is silent and can
// be re-enabled per action, or all at once via the "All sounds" preset.
//
// `taskComplete` fires on every Stop (i.e. once per turn), so the quiet profile
// uses a short, subtle 'blip' — never the ~1s 'fanfare' — to signal "your turn"
// without nagging during active back-and-forth. `alert` has no trigger today
// (kept audible here in case it gets wired up later).
const QUIET_OVERRIDES: Record<string, Partial<Record<SoundAction, SoundName>>> = {
  claude: { taskComplete: 'blip', approvalNeeded: 'alarm', inputNeeded: 'chime', alert: 'alarm' },
  codex: { taskComplete: 'blip', approvalNeeded: 'alarm', inputNeeded: 'beep', alert: 'alarm' },
};

// The original expressive per-CLI mappings, offered as the "All sounds" preset.
const FULL_CLI_ACTIONS: Record<string, Record<SoundAction, SoundName>> = {
  claude: {
    sessionStart: 'chime', sessionEnd: 'cascade', promptSubmit: 'ping', taskComplete: 'fanfare',
    toolRead: 'click', toolWrite: 'blip', toolEdit: 'blip', toolBash: 'click', toolGrep: 'click',
    toolGlob: 'click', toolWebFetch: 'ping', toolTask: 'chime', toolOther: 'click',
    approvalNeeded: 'alarm', inputNeeded: 'chime', alert: 'alarm', kill: 'thud', archive: 'ping',
    subagentStart: 'chirp', subagentStop: 'ping',
  },
  codex: {
    sessionStart: 'blip', sessionEnd: 'beep', promptSubmit: 'click', taskComplete: 'blip',
    toolRead: 'click', toolWrite: 'blip', toolEdit: 'blip', toolBash: 'beep', toolGrep: 'click',
    toolGlob: 'click', toolWebFetch: 'click', toolTask: 'beep', toolOther: 'click',
    approvalNeeded: 'alarm', inputNeeded: 'beep', alert: 'alarm', kill: 'thud', archive: 'click',
    subagentStart: 'blip', subagentStop: 'beep',
  },
};

/** The quiet (mostly-silent) action map for a CLI — used as the default and the "Quiet" preset. */
export function quietCliActions(cli: string): Record<SoundAction, SoundName> {
  return { ...SILENT_ACTIONS, ...(QUIET_OVERRIDES[cli] ?? QUIET_OVERRIDES.claude) };
}

/** The full (expressive) action map for a CLI — the "All sounds" preset. */
export function fullCliActions(cli: string): Record<SoundAction, SoundName> {
  return { ...(FULL_CLI_ACTIONS[cli] ?? FULL_CLI_ACTIONS.claude) };
}

export type CliSoundPreset = 'quiet' | 'full';

export const CLI_SOUND_PROFILES: Record<string, CliSoundConfig> = {
  claude: { enabled: true, volume: 0.7, actions: quietCliActions('claude') },
  codex: { enabled: true, volume: 0.5, actions: quietCliActions('codex') },
};

// ---------------------------------------------------------------------------
// Settings schema migration
// ---------------------------------------------------------------------------

/** Settings of removed features, deleted from storage when found (loadFromDb). */
export const REMOVED_SETTING_KEYS: readonly string[] = ['googleTtsApiKey', 'ttsEnabled', 'ttsVoiceEn', 'ttsVoiceZh', 'ttsSpeakingRate'];

/** Bump when adding a one-time migration in migrateSoundProfiles/loadFromDb. */
export const SETTINGS_SCHEMA_VERSION = 1;

function actionsEqual(
  a: Record<string, string | undefined> | undefined,
  b: Record<string, string>,
): boolean {
  if (!a) return false;
  const bKeys = Object.keys(b);
  if (Object.keys(a).length !== bKeys.length) return false;
  return bKeys.every((k) => a[k] === b[k]);
}

/**
 * v1 migration: quiet the per-CLI sound profiles for users who never customized
 * them (their `actions` still exactly equal the old loud defaults). Users who
 * tuned their sounds — or who are already on v1 — are left untouched, so this is
 * safe to run on every load and applies at most once.
 */
function migrateSoundProfiles(
  settings: Partial<SettingsState>,
): { settings: Partial<SettingsState>; didQuiet: boolean; bumped: boolean } {
  const version = typeof settings.settingsSchemaVersion === 'number' ? settings.settingsSchemaVersion : 0;
  if (version >= SETTINGS_SCHEMA_VERSION) return { settings, didQuiet: false, bumped: false };

  let didQuiet = false;
  let next: Partial<SettingsState> = { ...settings, settingsSchemaVersion: SETTINGS_SCHEMA_VERSION };
  const ss = settings.soundSettings;
  if (ss && ss.perCli) {
    const perCli = ss.perCli;
    const newPerCli = { ...perCli };
    (Object.keys(perCli) as Array<keyof typeof perCli>).forEach((cli) => {
      const cfg = perCli[cli];
      if (cfg && actionsEqual(cfg.actions, fullCliActions(String(cli)))) {
        newPerCli[cli] = { ...cfg, actions: quietCliActions(String(cli)) };
        didQuiet = true;
      }
    });
    if (didQuiet) next = { ...next, soundSettings: { ...ss, perCli: newPerCli } };
  }
  return { settings: next, didQuiet, bumped: true };
}

export const DEFAULT_AMBIENT_SETTINGS: AmbientSettings = {
  enabled: false,
  volume: 0.3,
  preset: 'off',
  roomSounds: false,
  roomVolume: 0.2,
};

// ---------------------------------------------------------------------------
// Sound action mapping
// ---------------------------------------------------------------------------

export interface SoundActionMap {
  [action: string]: string;
}

// ---------------------------------------------------------------------------
// Movement action mapping
// ---------------------------------------------------------------------------

export interface MovementActionMap {
  [action: string]: string;
}

// ---------------------------------------------------------------------------
// Store interface
// ---------------------------------------------------------------------------

interface SettingsState extends BrowserSettings {
  // Appearance
  themeName: ThemeName;
  fontSize: number;
  scanlineEnabled: boolean;
  /** Draw typed keys before the program echoes them (mosh-style local echo, `LocalEchoOverlay`). */
  instantTyping: boolean;
  animationIntensity: number;
  animationSpeed: number;
  characterModel: string;

  // Sound
  soundActions: SoundActionMap;
  movementActions: MovementActionMap;

  // Hooks
  hookDensity: 'high' | 'medium' | 'low' | 'off';

  // UI
  scene3dEnabled: boolean;
  toastEnabled: boolean;
  /** Desktop app: a system notification when a session's answer asks the user to reply "proceed" (Nov 8 2026). */
  proceedNotifyEnabled: boolean;
  autoSendQueue: boolean;
  defaultTerminalTheme: string;

  // API Keys (stored in localStorage for privacy)
  anthropicApiKey: string;
  openaiApiKey: string;


  // Translation / Explain (select-to-translate)
  translationEnabled: boolean;
  translationNativeLanguage: string;
  translationLearningLanguage: string;
  translationTrigger: 'auto' | 'alt' | 'off';
  /** When true, "Explain" modes fork the origin Claude session so the AI can
   *  ground the explanation in the prior conversation. Translate modes are
   *  unaffected (they're self-contained). */
  translationInheritContext: boolean;
  /** For "Explain" modes only: whether to attach the current file path to the
   *  prompt. 'ask' shows an inline Yes/No the first time; the answer is
   *  remembered as 'always'/'never'. Only applies when a file is open (file
   *  viewer) — terminal selections have no current file. */
  explainAttachFilePath: 'ask' | 'always' | 'never';
  /** SelectionPopup's Model/Effort "quick settings" row — remembered across
   *  popups like explainAttachFilePath above. Empty string means "inherit
   *  from the origin session" (the pre-existing default). Kept as separate
   *  Claude/Codex fields (mirrors SessionPrefs in remoteControlName.ts) so a
   *  Claude alias like "sonnet" never lands in a Codex id field or vice
   *  versa. selectionSpawnEffort only applies to Claude — Codex has no
   *  effort concept. */
  selectionSpawnModel: string;
  selectionSpawnCodexModel: string;
  selectionSpawnEffort: string;
  /** Where an Explain/Translate/custom spawn lands. 'window' (the default)
   *  goes straight to a real OS window that can be dragged to another monitor;
   *  'docked' keeps the older in-app CSS `FloatingTerminalPanel`, which cannot
   *  leave the app window. 'window' still falls back to the docked panel when
   *  no window can be opened — see `openFloatWindow`. */
  selectionSpawnTarget: 'window' | 'docked';

  // Autosave flash
  autosaveVisible: boolean;

  // Schema version — drives one-time migrations (e.g. quiet-by-default sounds)
  settingsSchemaVersion: number;

  // Actions
  loadFromDb: (settings: Partial<SettingsState>) => void;
  saveToDb: () => SettingsState;
  updateSoundSettings: (settings: Partial<SoundSettings>) => void;
  updateCliSoundConfig: (cli: string, config: Partial<CliSoundConfig>) => void;
  setCliActionSound: (cli: string, action: string, sound: string) => void;
  /** Apply a whole-profile preset ('quiet' = high-signal only, 'full' = all sounds) to one CLI. */
  applyCliSoundPreset: (cli: string, preset: CliSoundPreset) => void;
  updateAmbientSettings: (settings: Partial<AmbientSettings>) => void;
  updateLabelAlarms: (settings: Partial<LabelAlarmSettings>) => void;
  setThemeName: (theme: ThemeName) => void;
  setTheme: (theme: 'dark' | 'light') => void;
  setFontSize: (size: number) => void;
  setScanlineEnabled: (enabled: boolean) => void;
  setAnimationIntensity: (intensity: number) => void;
  setAnimationSpeed: (speed: number) => void;
  setCharacterModel: (model: string) => void;
  setHookDensity: (density: 'high' | 'medium' | 'low' | 'off') => void;
  setCompactMode: (compact: boolean) => void;
  setShowArchived: (show: boolean) => void;
  setGroupBy: (groupBy: BrowserSettings['groupBy']) => void;
  setSortBy: (sortBy: BrowserSettings['sortBy']) => void;
  setTerminalReplayBufferBytes: (bytes: number) => void;
  setKeepAwakeWhileWorking: (enabled: boolean) => void;
  setTerminalScrollbackLines: (lines: number) => void;
  setScene3dEnabled: (enabled: boolean) => void;
  setToastEnabled: (enabled: boolean) => void;
  setProceedNotifyEnabled: (enabled: boolean) => void;
  setAutoSendQueue: (enabled: boolean) => void;
  setDefaultTerminalTheme: (theme: string) => void;
  setSoundAction: (action: string, sound: string) => void;
  setMovementAction: (action: string, effect: string) => void;
  setApiKey: (provider: 'anthropic' | 'openai', key: string) => void;
  setInstantTyping: (enabled: boolean) => void;
  setTranslationEnabled: (enabled: boolean) => void;
  setTranslationNativeLanguage: (lang: string) => void;
  setTranslationLearningLanguage: (lang: string) => void;
  setTranslationTrigger: (trigger: 'auto' | 'alt' | 'off') => void;
  setTranslationInheritContext: (enabled: boolean) => void;
  setExplainAttachFilePath: (mode: 'ask' | 'always' | 'never') => void;
  setSelectionSpawnModel: (model: string) => void;
  setSelectionSpawnCodexModel: (model: string) => void;
  setSelectionSpawnEffort: (effort: string) => void;
  setSelectionSpawnTarget: (target: 'window' | 'docked') => void;
  persistSetting: (key: string, value: unknown) => Promise<void>;
  flashAutosave: () => void;
  resetDefaults: () => void;
}

// Helper to extract just data keys (no functions)
type FunctionKeys<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T];

type SettingsData = Omit<SettingsState, FunctionKeys<SettingsState>>;

const defaultSettings: SettingsData = {
  soundSettings: {
    enabled: true,
    volume: 0.5,
    muteApproval: false,
    muteInput: false,
    perCli: {
      claude: { ...CLI_SOUND_PROFILES.claude },
      codex: { ...CLI_SOUND_PROFILES.codex },
    },
  },
  ambientSettings: { ...DEFAULT_AMBIENT_SETTINGS },
  labelAlarms: {
    labels: [],
    soundEnabled: true,
  },
  theme: 'dark',
  compactMode: false,
  showArchived: false,
  groupBy: 'none',
  sortBy: 'activity',
  terminalReplayBufferBytes: DEFAULT_TERMINAL_REPLAY_BUFFER_BYTES,
  keepAwakeWhileWorking: false,
  terminalScrollbackLines: DEFAULT_TERMINAL_SCROLLBACK_LINES,
  themeName: 'windows-xp',
  fontSize: 13,
  scanlineEnabled: true,
  instantTyping: true,
  animationIntensity: 100,
  animationSpeed: 100,
  characterModel: 'robot',
  soundActions: {},
  movementActions: {},
  hookDensity: 'medium',
  scene3dEnabled: false,
  toastEnabled: true,
  proceedNotifyEnabled: true,
  autoSendQueue: false,
  defaultTerminalTheme: 'auto',
  anthropicApiKey: '',
  openaiApiKey: '',
  translationEnabled: true,
  translationNativeLanguage: '简体中文',
  translationLearningLanguage: 'English',
  translationTrigger: 'auto',
  translationInheritContext: true,
  explainAttachFilePath: 'ask',
  selectionSpawnModel: '',
  selectionSpawnCodexModel: '',
  selectionSpawnEffort: '',
  selectionSpawnTarget: 'window',
  autosaveVisible: false,
  settingsSchemaVersion: SETTINGS_SCHEMA_VERSION,
};

// ---------------------------------------------------------------------------
// Theme side-effects
// ---------------------------------------------------------------------------

function applyTheme(themeName: ThemeName): void {
  if (themeName === 'command-center') {
    document.body.removeAttribute('data-theme');
  } else {
    document.body.setAttribute('data-theme', themeName);
  }
}

function applyFontSize(size: number): void {
  document.documentElement.style.fontSize = size + 'px';
}

function applyScanline(enabled: boolean): void {
  document.body.classList.toggle('no-scanlines', !enabled);
}

function applyAnimationIntensity(value: number): void {
  document.documentElement.style.setProperty('--anim-intensity', String(value / 100));
}

function applyAnimationSpeed(value: number): void {
  document.documentElement.style.setProperty('--anim-speed', String(value / 100));
}

// ---------------------------------------------------------------------------
// Zustand store
// ---------------------------------------------------------------------------

/**
 * Set once loadFromDb has run. Outside the store's state so resetDefaults cannot clear it. A change made from outside
 * the Settings panel (a central's keep-awake op, src/lib/skillNoteOps.ts) waits for it, or the load would overwrite it.
 */
let loadedFromDb = false;
export function hasLoadedSettingsFromDb(): boolean {
  return loadedFromDb;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...defaultSettings,

  loadFromDb: (settings) => {
    loadedFromDb = true;
    // Cloud Voice was removed (Dec 15 2026): its saved settings, the Google API key above all, are deleted from
    // storage rather than left behind, and never enter the store.
    const stored = settings as Record<string, unknown>;
    const removed = REMOVED_SETTING_KEYS.filter((k) => k in stored);
    const kept = Object.fromEntries(Object.entries(stored).filter(([k]) => !REMOVED_SETTING_KEYS.includes(k))) as Partial<SettingsState>;
    if (removed.length > 0) void db.settings.bulkDelete(removed).catch(() => undefined);
    // One-time migration: quiet untouched (old loud-default) per-CLI sound profiles.
    const { settings: migrated, didQuiet, bumped } = migrateSoundProfiles(kept);
    set({ ...migrated });
    // Apply visual side effects
    const state = get();
    applyTheme(state.themeName);
    applyFontSize(state.fontSize);
    applyScanline(state.scanlineEnabled);
    applyAnimationIntensity(state.animationIntensity);
    applyAnimationSpeed(state.animationSpeed);
    // Persist the migration result so it runs at most once.
    if (bumped) {
      if (didQuiet) get().persistSetting('soundSettings', JSON.stringify(get().soundSettings));
      get().persistSetting('settingsSchemaVersion', SETTINGS_SCHEMA_VERSION);
    }
  },

  saveToDb: () => {
    const state = get();
    return { ...state };
  },

  updateSoundSettings: (updates) => {
    set((state) => ({
      soundSettings: { ...state.soundSettings, ...updates },
    }));
    get().persistSetting('soundSettings', JSON.stringify(get().soundSettings));
  },

  updateCliSoundConfig: (cli, config) => {
    set((state) => {
      const perCli = state.soundSettings.perCli;
      const current = perCli[cli as keyof typeof perCli];
      if (!current) return {};
      return {
        soundSettings: {
          ...state.soundSettings,
          perCli: {
            ...perCli,
            [cli]: { ...current, ...config },
          },
        },
      };
    });
    get().persistSetting('soundSettings', JSON.stringify(get().soundSettings));
  },

  setCliActionSound: (cli, action, sound) => {
    set((state) => {
      const perCli = state.soundSettings.perCli;
      const current = perCli[cli as keyof typeof perCli];
      if (!current) return {};
      return {
        soundSettings: {
          ...state.soundSettings,
          perCli: {
            ...perCli,
            [cli]: {
              ...current,
              actions: { ...current.actions, [action]: sound },
            },
          },
        },
      };
    });
    get().persistSetting('soundSettings', JSON.stringify(get().soundSettings));
  },

  applyCliSoundPreset: (cli, preset) => {
    const actions = preset === 'quiet' ? quietCliActions(cli) : fullCliActions(cli);
    set((state) => {
      const perCli = state.soundSettings.perCli;
      const current = perCli[cli as keyof typeof perCli];
      if (!current) return {};
      return {
        soundSettings: {
          ...state.soundSettings,
          perCli: {
            ...perCli,
            [cli]: { ...current, actions },
          },
        },
      };
    });
    get().persistSetting('soundSettings', JSON.stringify(get().soundSettings));
  },

  updateAmbientSettings: (updates) => {
    set((state) => ({
      ambientSettings: { ...state.ambientSettings, ...updates },
    }));
    get().persistSetting('ambientSettings', JSON.stringify(get().ambientSettings));
  },

  updateLabelAlarms: (updates) => {
    set((state) => ({
      labelAlarms: { ...state.labelAlarms, ...updates },
    }));
    get().persistSetting('labelAlarms', JSON.stringify(get().labelAlarms));
  },

  setThemeName: (themeName) => {
    applyTheme(themeName);
    set({ themeName });
    get().persistSetting('themeName', themeName);
  },

  setTheme: (theme) => set({ theme }),

  setFontSize: (fontSize) => {
    applyFontSize(fontSize);
    set({ fontSize });
    get().persistSetting('fontSize', fontSize);
  },

  setScanlineEnabled: (scanlineEnabled) => {
    applyScanline(scanlineEnabled);
    set({ scanlineEnabled });
    get().persistSetting('scanlineEnabled', scanlineEnabled);
  },

  setAnimationIntensity: (animationIntensity) => {
    applyAnimationIntensity(animationIntensity);
    set({ animationIntensity });
    get().persistSetting('animationIntensity', animationIntensity);
  },

  setAnimationSpeed: (animationSpeed) => {
    applyAnimationSpeed(animationSpeed);
    set({ animationSpeed });
    get().persistSetting('animationSpeed', animationSpeed);
  },

  setCharacterModel: (characterModel) => {
    set({ characterModel });
    get().persistSetting('characterModel', characterModel);
  },

  setHookDensity: (hookDensity) => {
    set({ hookDensity });
    get().persistSetting('hookDensity', hookDensity);
  },

  setCompactMode: (compactMode) => set({ compactMode }),
  setShowArchived: (showArchived) => set({ showArchived }),
  setGroupBy: (groupBy) => set({ groupBy }),
  setSortBy: (sortBy) => set({ sortBy }),

  setTerminalReplayBufferBytes: (bytes) => {
    const clamped = clampReplayBufferBytes(bytes);
    set({ terminalReplayBufferBytes: clamped });
    get().persistSetting('terminalReplayBufferBytes', clamped);
  },

  setKeepAwakeWhileWorking: (enabled) => {
    set({ keepAwakeWhileWorking: enabled });
    get().persistSetting('keepAwakeWhileWorking', enabled);
  },

  setTerminalScrollbackLines: (lines) => {
    const clamped = clampScrollbackLines(lines);
    set({ terminalScrollbackLines: clamped });
    get().persistSetting('terminalScrollbackLines', clamped);
  },

  setScene3dEnabled: (scene3dEnabled) => {
    set({ scene3dEnabled });
    get().persistSetting('scene3dEnabled', scene3dEnabled);
  },

  setToastEnabled: (toastEnabled) => {
    set({ toastEnabled });
    get().persistSetting('toastEnabled', toastEnabled);
  },

  setProceedNotifyEnabled: (proceedNotifyEnabled) => {
    set({ proceedNotifyEnabled });
    get().persistSetting('proceedNotifyEnabled', proceedNotifyEnabled);
  },

  setAutoSendQueue: (autoSendQueue) => {
    set({ autoSendQueue });
    get().persistSetting('autoSendQueue', autoSendQueue);
  },

  setDefaultTerminalTheme: (defaultTerminalTheme) => {
    set({ defaultTerminalTheme });
    get().persistSetting('defaultTerminalTheme', defaultTerminalTheme);
  },

  setSoundAction: (action, sound) => {
    set((state) => ({
      soundActions: { ...state.soundActions, [action]: sound },
    }));
    const actions = get().soundActions;
    get().persistSetting('soundActions', JSON.stringify(actions));
  },

  setMovementAction: (action, effect) => {
    set((state) => ({
      movementActions: { ...state.movementActions, [action]: effect },
    }));
    const actions = get().movementActions;
    get().persistSetting('movementActions', JSON.stringify(actions));
  },

  setApiKey: (provider, key) => {
    const fieldMap = {
      anthropic: 'anthropicApiKey',
      openai: 'openaiApiKey',
    } as const;
    set({ [fieldMap[provider]]: key });
    get().persistSetting(fieldMap[provider], key);
  },

  setInstantTyping: (enabled) => { set({ instantTyping: enabled }); get().persistSetting('instantTyping', enabled); },
  setTranslationEnabled: (enabled) => { set({ translationEnabled: enabled }); get().persistSetting('translationEnabled', enabled); },
  setTranslationNativeLanguage: (lang) => { set({ translationNativeLanguage: lang }); get().persistSetting('translationNativeLanguage', lang); },
  setTranslationLearningLanguage: (lang) => { set({ translationLearningLanguage: lang }); get().persistSetting('translationLearningLanguage', lang); },
  setTranslationTrigger: (trigger) => { set({ translationTrigger: trigger }); get().persistSetting('translationTrigger', trigger); },
  setTranslationInheritContext: (enabled) => { set({ translationInheritContext: enabled }); get().persistSetting('translationInheritContext', enabled); },
  setExplainAttachFilePath: (mode) => { set({ explainAttachFilePath: mode }); get().persistSetting('explainAttachFilePath', mode); },
  setSelectionSpawnModel: (model) => { set({ selectionSpawnModel: model }); get().persistSetting('selectionSpawnModel', model); },
  setSelectionSpawnCodexModel: (model) => { set({ selectionSpawnCodexModel: model }); get().persistSetting('selectionSpawnCodexModel', model); },
  setSelectionSpawnEffort: (effort) => { set({ selectionSpawnEffort: effort }); get().persistSetting('selectionSpawnEffort', effort); },
  setSelectionSpawnTarget: (target) => { set({ selectionSpawnTarget: target }); get().persistSetting('selectionSpawnTarget', target); },

  // #46: Safe serializer to prevent circular reference crashes
  persistSetting: async (key, value) => {
    try {
      // Validate serialization before persisting
      if (typeof value === 'object' && value !== null) {
        try { JSON.stringify(value); } catch { return; }
      }
      await db.settings.put({ key, value, updatedAt: Date.now() });
      get().flashAutosave();
    } catch {
      // Silently fail - settings are still in memory
    }
  },

  flashAutosave: () => {
    set({ autosaveVisible: true });
    setTimeout(() => set({ autosaveVisible: false }), 2000);
  },

  resetDefaults: () => {
    set({ ...defaultSettings });
    applyTheme(defaultSettings.themeName);
    applyFontSize(defaultSettings.fontSize);
    applyScanline(defaultSettings.scanlineEnabled);
    applyAnimationIntensity(defaultSettings.animationIntensity);
    applyAnimationSpeed(defaultSettings.animationSpeed);
    // Persist all defaults
    const state = get();
    for (const [key, value] of Object.entries(defaultSettings)) {
      if (typeof value !== 'function') {
        state.persistSetting(key, typeof value === 'object' ? JSON.stringify(value) : value);
      }
    }
  },
}));
