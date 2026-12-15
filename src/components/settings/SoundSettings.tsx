import { useState } from 'react';
import { useSettingsStore } from '@/stores/settingsStore';
import {
  soundEngine,
  ACTION_LABELS,
  ACTION_CATEGORIES,
  type SoundName,
  type SoundAction,
} from '@/lib/soundEngine';
import { ambientEngine } from '@/lib/ambientEngine';
import { IS_LITE } from '@/lib/edition';
import { useIsDesktopApp } from '@/lib/platform';
import type { AmbientPreset } from '@/types';
import Select from '@/components/ui/Select';
import AlertLevelSettings from './AlertLevelSettings';
import type { SelectOption } from '@/components/ui/Select';
import styles from '@/styles/modules/Settings.module.css';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CLI_TABS = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
] as const;

type CliTabId = (typeof CLI_TABS)[number]['id'];

const SOUND_NAMES = soundEngine.getSoundNames();
const SOUND_OPTIONS: SelectOption[] = SOUND_NAMES.map((s) => ({ value: s, label: s }));

const AMBIENT_PRESETS: Array<{ value: AmbientPreset; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'rain', label: 'Rain' },
  { value: 'lofi', label: 'Lo-fi Hum' },
  { value: 'serverRoom', label: 'Server Room' },
  { value: 'deepSpace', label: 'Deep Space' },
  { value: 'coffeeShop', label: 'Coffee Shop' },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function SoundSettings() {
  const [activeCliTab, setActiveCliTab] = useState<CliTabId>('claude');

  // Master settings
  const soundEnabled = useSettingsStore((s) => s.soundSettings.enabled);
  const soundVolume = useSettingsStore((s) => s.soundSettings.volume);
  const updateSoundSettings = useSettingsStore((s) => s.updateSoundSettings);

  // Per-CLI settings
  const perCli = useSettingsStore((s) => s.soundSettings.perCli);
  const updateCliSoundConfig = useSettingsStore((s) => s.updateCliSoundConfig);
  const setCliActionSound = useSettingsStore((s) => s.setCliActionSound);
  const applyCliSoundPreset = useSettingsStore((s) => s.applyCliSoundPreset);

  // Ambient settings
  const ambientSettings = useSettingsStore((s) => s.ambientSettings);
  const updateAmbientSettings = useSettingsStore((s) => s.updateAmbientSettings);

  // Notifications
  const toastEnabled = useSettingsStore((s) => s.toastEnabled);
  const setToastEnabled = useSettingsStore((s) => s.setToastEnabled);
  const proceedNotifyEnabled = useSettingsStore((s) => s.proceedNotifyEnabled);
  const setProceedNotifyEnabled = useSettingsStore((s) => s.setProceedNotifyEnabled);
  const isDesktopApp = useIsDesktopApp();

  const activeCliConfig = perCli[activeCliTab];

  function handlePreview(soundName: SoundName) {
    soundEngine.preview(soundName);
  }

  function handleAmbientPresetChange(preset: AmbientPreset) {
    updateAmbientSettings({ preset });
    if (preset === 'off') {
      ambientEngine.stop();
    } else if (ambientSettings.enabled) {
      ambientEngine.start(preset, ambientSettings.volume);
    }
  }

  function handleAmbientToggle(enabled: boolean) {
    updateAmbientSettings({ enabled });
    if (enabled && ambientSettings.preset !== 'off') {
      ambientEngine.start(ambientSettings.preset, ambientSettings.volume);
    } else {
      ambientEngine.stop();
    }
  }

  function handleAmbientVolume(volume: number) {
    updateAmbientSettings({ volume });
    ambientEngine.setVolume(volume);
  }

  return (
    <div>
      {/* Master Sound Toggle + Volume */}
      <div className={styles.section}>
        <h4>Master Sound</h4>
        <div className={styles.soundControls}>
          <label className={styles.toggleLabel}>
            <input
              type="checkbox"
              checked={soundEnabled}
              onChange={(e) => updateSoundSettings({ enabled: e.target.checked })}
            />
            <span className={styles.toggleSwitch} />
            <span>Enable sound effects</span>
          </label>

          <div className={styles.volumeControl}>
            <span>Master Volume</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={soundVolume}
              onChange={(e) => updateSoundSettings({ volume: Number(e.target.value) })}
            />
            <span className={styles.volumeDisplay}>
              {Math.round(soundVolume * 100)}%
            </span>
          </div>
        </div>
      </div>

      {/* Per-CLI Tabs */}
      <div className={styles.section}>
        <h4>Per-CLI Sound Profiles</h4>

        {/* CLI Tab Bar */}
        <div className={styles.tabs} style={{ marginBottom: 0, paddingLeft: 0 }}>
          {CLI_TABS.map((tab) => (
            <button
              key={tab.id}
              className={`${styles.tab}${activeCliTab === tab.id ? ` ${styles.active}` : ''}`}
              onClick={() => setActiveCliTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Active CLI Config */}
        <div style={{ padding: '12px 0' }}>
          {/* CLI enable + volume */}
          <div className={styles.soundControls} style={{ marginBottom: 12 }}>
            <label className={styles.toggleLabel}>
              <input
                type="checkbox"
                checked={activeCliConfig.enabled}
                onChange={(e) =>
                  updateCliSoundConfig(activeCliTab, { enabled: e.target.checked })
                }
              />
              <span className={styles.toggleSwitch} />
              <span>Enable {CLI_TABS.find((t) => t.id === activeCliTab)?.label} sounds</span>
            </label>

            <div className={styles.volumeControl}>
              <span>Volume</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={activeCliConfig.volume}
                onChange={(e) =>
                  updateCliSoundConfig(activeCliTab, { volume: Number(e.target.value) })
                }
              />
              <span className={styles.volumeDisplay}>
                {Math.round(activeCliConfig.volume * 100)}%
              </span>
            </div>
          </div>

          {/* Quick presets — quiet by default, one click to restore everything */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, opacity: 0.7 }}>Preset:</span>
            <button
              className={styles.testBtn ?? styles.button}
              onClick={() => applyCliSoundPreset(activeCliTab, 'quiet')}
            >
              Quiet
            </button>
            <button
              className={styles.testBtn ?? styles.button}
              onClick={() => applyCliSoundPreset(activeCliTab, 'full')}
            >
              All sounds
            </button>
            <span style={{ fontSize: 11, opacity: 0.6 }}>
              Quiet plays only approval, input &amp; done — enable more per action below.
            </span>
          </div>

          {/* Per-Action Sound Dropdowns */}
          <div className={styles.soundActionGrid}>
            {ACTION_CATEGORIES.map((category) => (
              <div key={category.label}>
                <div className={styles.soundCategoryLabel}>{category.label}</div>
                {category.actions.map((action: SoundAction) => {
                  const currentSound = (activeCliConfig.actions[action] ?? 'none') as SoundName;
                  return (
                    <div key={action} className={styles.soundActionRow}>
                      <span className={styles.soundActionLabel}>
                        {ACTION_LABELS[action]}
                      </span>
                      <Select
                        value={currentSound}
                        onChange={(val) =>
                          setCliActionSound(activeCliTab, action, val)
                        }
                        options={SOUND_OPTIONS}
                      />
                      <button
                        className={styles.soundPreviewBtn}
                        title="Preview sound"
                        onClick={() => handlePreview(currentSound)}
                      >
                        &#9654;
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Ambient & White Noise */}
      <div className={styles.section}>
        <h4>Ambient & White Noise</h4>
        <div className={styles.soundControls}>
          <label className={styles.toggleLabel}>
            <input
              type="checkbox"
              checked={ambientSettings.enabled}
              onChange={(e) => handleAmbientToggle(e.target.checked)}
            />
            <span className={styles.toggleSwitch} />
            <span>Enable ambient sounds</span>
          </label>

          <div className={styles.volumeControl}>
            <span>Volume</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={ambientSettings.volume}
              onChange={(e) => handleAmbientVolume(Number(e.target.value))}
            />
            <span className={styles.volumeDisplay}>
              {Math.round(ambientSettings.volume * 100)}%
            </span>
          </div>

          {/* Preset Dropdown */}
          <div className={styles.soundActionRow} style={{ padding: 0 }}>
            <span className={styles.soundActionLabel}>Preset</span>
            <Select
              value={ambientSettings.preset}
              onChange={(val) => handleAmbientPresetChange(val as AmbientPreset)}
              options={AMBIENT_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
              style={{ width: 140 }}
            />
          </div>

          {/* Room Activity Sounds */}
          <label className={styles.toggleLabel} style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={ambientSettings.roomSounds}
              onChange={(e) => updateAmbientSettings({ roomSounds: e.target.checked })}
            />
            <span className={styles.toggleSwitch} />
            <span>Room activity sounds</span>
          </label>

          {ambientSettings.roomSounds && (
            <div className={styles.volumeControl}>
              <span>Room Volume</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={ambientSettings.roomVolume}
                onChange={(e) =>
                  updateAmbientSettings({ roomVolume: Number(e.target.value) })
                }
              />
              <span className={styles.volumeDisplay}>
                {Math.round(ambientSettings.roomVolume * 100)}%
              </span>
            </div>
          )}
        </div>
      </div>

      {/* What each alert level does (Nov 25 2026). Lite keeps Mute and Alert, which the server maps onto levels. */}
      {!IS_LITE && <AlertLevelSettings />}

      {/* Notifications */}
      <div className={styles.section}>
        <h4>Notifications</h4>
        <label className={styles.toggleLabel}>
          <input
            type="checkbox"
            checked={toastEnabled}
            onChange={(e) => setToastEnabled(e.target.checked)}
          />
          <span className={styles.toggleSwitch} />
          <span>Show toast notifications</span>
        </label>
        {isDesktopApp && (
          <label className={styles.toggleLabel}>
            <input
              type="checkbox"
              checked={proceedNotifyEnabled}
              onChange={(e) => setProceedNotifyEnabled(e.target.checked)}
            />
            <span className={styles.toggleSwitch} />
            <span>System notification when a session waits for &ldquo;proceed&rdquo;</span>
          </label>
        )}
      </div>
    </div>
  );
}
