import { lazy, Suspense, useState, useRef, useEffect } from 'react';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUiStore } from '@/stores/uiStore';
import {
  MIN_TERMINAL_SCROLLBACK_LINES,
  MAX_TERMINAL_SCROLLBACK_LINES,
} from '@/types/terminal';
import Modal from '@/components/ui/Modal';
import ThemeSettings from './ThemeSettings';
import SoundSettings from './SoundSettings';
import HookSettings from './HookSettings';
import ApiKeySettings from './ApiKeySettings';
import TranslationSettings from './TranslationSettings';

import ShortcutSettings from './ShortcutSettings';
import AgentAccountsSettings from './AgentAccountsSettings';
import AgentCliSettings from './AgentCliSettings';
import CentralSessionsSetting from './CentralSessionsSetting';
import VoiceCallSetting from './VoiceCallSetting';
import SessionSleepSetting from './SessionSleepSetting';
import CliUpdateRestartSetting from './CliUpdateRestartSetting';
import { isNativeMobileApp } from '@/lib/platform';
import { APP_BUILD, APP_VERSION, versionSummary } from '@/lib/appVersion';
import { IS_LITE, LITE_SETTINGS_TABS } from '@/lib/edition';
import KeepAwakeControl from './KeepAwakeControl';
import LanguageSetting from './LanguageSetting';
import { useT } from '@/stores/languageStore';
import { useSettingsFilter } from '@/hooks/useSettingsFilter';
import type { MessageKey } from '@/lib/i18n';
import { focusSettingsTrigger, SETTINGS_TRIGGER_ATTR, useAccountOffered } from './accountOffered';
import headerStyles from '@/styles/modules/Header.module.css';
import styles from '@/styles/modules/Settings.module.css';

type SettingsTab = 'account' | 'appearance' | 'sound' | 'hooks' | 'apikeys' | 'translation' | 'shortcuts' | 'advanced';

// Settings › Account (Dec 23 2026: the header's User Center moved here). Lazy: it carries the cloud panel.
const AccountSettings = lazy(() => import('./AccountSettings'));

// `hideInNativeApp`: HOOKS installs hooks into this Mac's CLI settings and
// SHORTCUTS needs a hardware keyboard; neither is a phone setting (AASC-17).
// ACCOUNT shows only where the account is offered (`useAccountOffered`), and never in search: it holds no settings.
const TABS: Array<{ id: SettingsTab; label: MessageKey; hideInNativeApp?: boolean }> = [
  { id: 'account', label: 'settings.tab.account' },
  { id: 'appearance', label: 'settings.tab.appearance' },
  { id: 'sound', label: 'settings.tab.sound' },
  { id: 'hooks', label: 'settings.tab.hooks', hideInNativeApp: true },
  { id: 'apikeys', label: 'settings.tab.apikeys' },
  { id: 'translation', label: 'settings.tab.translation' },
  { id: 'shortcuts', label: 'settings.tab.shortcuts', hideInNativeApp: true },
  { id: 'advanced', label: 'settings.tab.advanced' },
];

// A phone has its own Settings in the phone app (More → Settings, AASC-47).
export default function SettingsPanel() {
  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance');
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const shownCount = useSettingsFilter(resultsRef, searching ? query : '', styles.section, 'data-settings-tab');
  const t = useT();
  const autosaveVisible = useSettingsStore((s) => s.autosaveVisible);
  const resetDefaults = useSettingsStore((s) => s.resetDefaults);
  const importFileRef = useRef<HTMLInputElement>(null);

  function handleExport() {
    const state = useSettingsStore.getState();
    const exportData: Record<string, unknown> = {};
    const skipKeys = new Set([
      'loadFromDb', 'saveToDb', 'updateSoundSettings', 'updateLabelAlarms',
      'setThemeName', 'setTheme', 'setFontSize', 'setScanlineEnabled',
      'setAnimationIntensity', 'setAnimationSpeed', 'setCharacterModel',
      'setHookDensity', 'setCompactMode', 'setShowArchived', 'setGroupBy',
      'setSortBy', 'setToastEnabled',
      'setAutoSendQueue', 'setDefaultTerminalTheme', 'setSoundAction',
      'setMovementAction', 'setApiKey', 'persistSetting',
      'flashAutosave', 'resetDefaults', 'autosaveVisible',
    ]);
    for (const [key, value] of Object.entries(state)) {
      if (!skipKeys.has(key) && typeof value !== 'function') {
        exportData[key] = value;
      }
    }
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'claude-dashboard-settings.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImport(file: File) {
    try {
      const text = await file.text();
      const imported = JSON.parse(text);
      const state = useSettingsStore.getState();
      state.loadFromDb(imported);
      // Persist each imported setting
      for (const [key, value] of Object.entries(imported)) {
        if (typeof value !== 'function') {
          await state.persistSetting(
            key,
            typeof value === 'object' ? JSON.stringify(value) : value,
          );
        }
      }
    } catch {
      // Import failed silently
    }
  }

  const accountOffered = useAccountOffered();
  const visibleTabs = TABS.filter((tab) =>
    !(tab.hideInNativeApp && isNativeMobileApp()) &&
    (!IS_LITE || LITE_SETTINGS_TABS.has(tab.id)) &&
    (tab.id !== 'account' || accountOffered));
  // The tab last used opens again; one no longer shown (the account went away) falls back to Appearance.
  const shownTab: SettingsTab = visibleTabs.some((tab) => tab.id === activeTab) ? activeTab : 'appearance';
  const searchedTabs = visibleTabs.filter((tab) => tab.id !== 'account');
  const tabContent = (tab: SettingsTab) => (
    <>
      {tab === 'account' && <Suspense fallback={null}><AccountSettings /></Suspense>}
      {/* Language leads Appearance (Dec 10 2026): Lite keeps this tab, so Lite gets it too. */}
      {tab === 'appearance' && <LanguageSetting />}
      {tab === 'appearance' && <ThemeSettings />}
      {/* Lite has no ADVANCED tab, and "Always" acts on its own: its off switch lives here. */}
      {tab === 'appearance' && IS_LITE && <KeepAwakeControl />}
      {/* The CLI-update restart acts on its own too (Dec 2 2026): Lite's off switch is here as well. */}
      {tab === 'appearance' && IS_LITE && <CliUpdateRestartSetting />}
      {tab === 'sound' && <SoundSettings />}
      {tab === 'hooks' && <HookSettings />}
      {tab === 'apikeys' && <ApiKeySettings />}
      {tab === 'translation' && <TranslationSettings />}
      {tab === 'shortcuts' && <ShortcutSettings />}
      {tab === 'advanced' && (
        <AdvancedSettings
          onExport={handleExport}
          onImportClick={() => importFileRef.current?.click()}
          onReset={resetDefaults}
        />
      )}
    </>
  );

  return (
    // Modal restores no focus: closing (Esc, ✕, backdrop) hands it back to the header button (Dec 23 2026).
    <Modal modalId="settings" title={t('settings.title')} panelClassName={styles.settingsModal} onClose={focusSettingsTrigger}>
      <div className={styles.panel}>
        {/* Autosave indicator */}
        <div
          className={`${styles.autosaveIndicator}${autosaveVisible ? ` ${styles.visible}` : ''}`}
          style={{ marginBottom: '8px' }}
        >
          {t('settings.saved')}
        </div>

        {/* Search (Dec 15 2026): every tab's sections that match, in place of the tabs while it has words. */}
        <div className={styles.search}>
          <input
            type="search"
            className={styles.searchInput}
            placeholder={t('settings.search.placeholder')}
            aria-label={t('settings.search.placeholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); } }}
          />
          {searching && <span className={styles.searchCount} aria-live="polite">{shownCount === 0 ? t('settings.search.none') : t('settings.search.count', { count: shownCount })}</span>}
        </div>

        {/* Tab Navigation */}
        {!searching && (
          <div className={styles.tabs}>
            {visibleTabs.map((tab) => (
              <button
                key={tab.id}
                className={`${styles.tab}${shownTab === tab.id ? ` ${styles.active}` : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {t(tab.label)}
              </button>
            ))}
          </div>
        )}

        {/* Tab Content: one tab, or while searching every tab under its name, filtered (useSettingsFilter) */}
        <div ref={resultsRef} className={styles.tabBody}>
          {searching
            ? searchedTabs.map((tab) => (
              <section key={tab.id} data-settings-tab={tab.id} aria-label={t(tab.label)}>
                <h3 className={styles.searchTabName}>{t(tab.label)}</h3>
                {tabContent(tab.id)}
              </section>
            ))
            : tabContent(shownTab)}
        </div>

        {/* Hidden file input for import */}
        <input
          ref={importFileRef}
          type="file"
          accept=".json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleImport(file);
            e.target.value = '';
          }}
        />
      </div>
    </Modal>
  );
}

// The header's Settings button. Where the account is offered it is "Settings and account", a person
// with a small gear (Dec 23 2026: it replaced the User Center button); elsewhere the plain gear.
export function SettingsButton() {
  const openModal = useUiStore((s) => s.openModal);
  const t = useT();
  const account = useAccountOffered();
  const label = account ? t('header.settingsAccount') : t('header.settings');

  return (
    <button
      onClick={() => openModal('settings')}
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      className={headerStyles.headerIconBtn}
      {...{ [SETTINGS_TRIGGER_ATTR]: '' }}
    >
      {account ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="9" cy="7" r="4" />
          <path d="M10 15H6a4 4 0 0 0-4 4v2" />
          <circle cx="18" cy="15" r="3" />
          <path d="m21.7 16.4-.9-.3" /><path d="m15.2 13.9-.9-.3" /><path d="m16.6 18.7.3-.9" /><path d="m19.1 12.2.3-.9" />
          <path d="m19.6 18.7-.4-1" /><path d="m16.8 12.3-.4-1" /><path d="m14.3 16.6 1-.4" /><path d="m20.7 13.8 1-.4" />
        </svg>
      ) : (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
      )}
    </button>
  );
}

// ── Terminal scrollback replay buffer control ──
const BYTES_PER_MB = 1024 * 1024;
const BUFFER_PRESETS_MB = [1, 2, 5, 10, 20];
const BUFFER_MIN_MB = 0.25;
const BUFFER_MAX_MB = 32;

/** Live-scrollback presets, in lines. Mirrors BUFFER_PRESETS_MB in spirit. */
const SCROLLBACK_PRESETS = [5_000, 20_000, 50_000, 100_000];

/** Format an MB value without trailing zeros: 2 → "2", 0.25 → "0.25". */
function formatMb(mb: number): string {
  return String(Math.round(mb * 100) / 100);
}

function TerminalBufferControl() {
  const bytes = useSettingsStore((s) => s.terminalReplayBufferBytes);
  const setBytes = useSettingsStore((s) => s.setTerminalReplayBufferBytes);
  const scrollback = useSettingsStore((s) => s.terminalScrollbackLines);
  const setScrollback = useSettingsStore((s) => s.setTerminalScrollbackLines);
  const currentMb = bytes / BYTES_PER_MB;

  // Same draft-then-commit pattern as the buffer input below.
  const [scrollbackDraft, setScrollbackDraft] = useState(() => String(scrollback));
  useEffect(() => { setScrollbackDraft(String(scrollback)); }, [scrollback]);

  const commitScrollback = (value: string) => {
    const lines = parseInt(value, 10);
    if (!Number.isFinite(lines)) {
      setScrollbackDraft(String(scrollback)); // revert non-numeric
      return;
    }
    setScrollback(lines); // store clamps; effect re-syncs the draft
  };

  // Local draft so the user can type freely; commit (with clamp) on blur/Enter.
  const [draft, setDraft] = useState(() => formatMb(currentMb));
  // Re-sync the draft whenever the stored (clamped) value changes — covers
  // preset clicks, Reset to Defaults, and clamp-on-commit.
  useEffect(() => {
    setDraft(formatMb(bytes / BYTES_PER_MB));
  }, [bytes]);

  const commitDraft = (value: string) => {
    const mb = parseFloat(value);
    if (!Number.isFinite(mb)) {
      setDraft(formatMb(bytes / BYTES_PER_MB)); // revert non-numeric
      return;
    }
    setBytes(mb * BYTES_PER_MB); // store clamps; effect re-syncs the draft
  };

  // Both boxes commit on blur, but Esc closes the modal by unmounting it, and an
  // unmounted input never blurs: a typed value was silently dropped. Commit what
  // is still pending on the way out.
  const pendingRef = useRef({ draft, scrollbackDraft, commitDraft, commitScrollback });
  useEffect(() => {
    pendingRef.current = { draft, scrollbackDraft, commitDraft, commitScrollback };
  });
  useEffect(() => () => {
    const p = pendingRef.current;
    const s = useSettingsStore.getState();
    if (p.draft !== formatMb(s.terminalReplayBufferBytes / BYTES_PER_MB)) p.commitDraft(p.draft);
    if (p.scrollbackDraft !== String(s.terminalScrollbackLines)) p.commitScrollback(p.scrollbackDraft);
  }, []);

  return (
    <div className={styles.section}>
      <h4>Terminal</h4>
      <p className={styles.settingsHint}>
        Scrollback replay buffer — how much history is restored when a terminal
        reconnects, the app reloads, or a session resumes. Larger means deeper
        scroll-up, but more memory per terminal.
      </p>
      <div className={styles.bufferRow}>
        <input
          className={styles.bufferInput}
          type="number"
          min={BUFFER_MIN_MB}
          max={BUFFER_MAX_MB}
          step={0.25}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={(e) => commitDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          aria-label="Terminal scrollback replay buffer size in megabytes"
        />
        <span className={styles.bufferUnit}>MB</span>
      </div>
      <div className={styles.bufferPresets}>
        {BUFFER_PRESETS_MB.map((mb) => {
          const active = Math.abs(currentMb - mb) < 0.001;
          return (
            <button
              key={mb}
              type="button"
              className={`${styles.bufferPreset}${active ? ` ${styles.bufferPresetActive}` : ''}`}
              onClick={() => setBytes(mb * BYTES_PER_MB)}
            >
              {mb} MB
            </button>
          );
        })}
      </div>
      <p className={styles.settingsHint}>
        Applies to newly created terminals. Range {BUFFER_MIN_MB}–{BUFFER_MAX_MB} MB.
      </p>

      <p className={styles.settingsHint}>
        Live scrollback — how many lines each open terminal keeps in memory.
        Deeper scroll-up costs renderer memory (roughly 1&nbsp;KB per line at a
        typical width), and unlike the replay buffer it is not restored on
        reload.
      </p>
      <div className={styles.bufferRow}>
        <input
          className={styles.bufferInput}
          type="number"
          min={MIN_TERMINAL_SCROLLBACK_LINES}
          max={MAX_TERMINAL_SCROLLBACK_LINES}
          step={1000}
          value={scrollbackDraft}
          onChange={(e) => setScrollbackDraft(e.target.value)}
          onBlur={(e) => commitScrollback(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          aria-label="Terminal live scrollback in lines"
        />
        <span className={styles.bufferUnit}>lines</span>
      </div>
      <div className={styles.bufferPresets}>
        {SCROLLBACK_PRESETS.map((lines) => (
          <button
            key={lines}
            type="button"
            className={`${styles.bufferPreset}${scrollback === lines ? ` ${styles.bufferPresetActive}` : ''}`}
            onClick={() => setScrollback(lines)}
          >
            {lines.toLocaleString()}
          </button>
        ))}
      </div>
      <p className={styles.settingsHint}>
        Applies to newly opened terminals. Range{' '}
        {MIN_TERMINAL_SCROLLBACK_LINES.toLocaleString()}–
        {MAX_TERMINAL_SCROLLBACK_LINES.toLocaleString()} lines.
      </p>
    </div>
  );
}

type CopyState = 'idle' | 'copied' | 'failed';
const COPY_LABEL: Record<CopyState, string> = { idle: 'Copy version info', copied: 'Copied', failed: 'Couldn’t copy' };
const COPY_RESET_MS = 2000;

/** `26 Oct 2026, 15:40` in the viewer's locale; the raw stamp if it is no date. */
function builtWords(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Which AASC this is: the version, and when and from which commit it was built (two builds can share a version). */
function AboutSection() {
  const [copy, setCopy] = useState<CopyState>('idle');
  useEffect(() => {
    if (copy === 'idle') return;
    const t = setTimeout(() => setCopy('idle'), COPY_RESET_MS);
    return () => clearTimeout(t);
  }, [copy]);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(versionSummary());
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };
  return (
    <section className={styles.section} aria-labelledby="settings-about">
      <h4 id="settings-about">About</h4>
      <dl className={styles.aboutRows}>
        <dt>AASC</dt>
        <dd>{APP_VERSION ?? 'Unknown'}</dd>
        {APP_BUILD && (
          <>
            <dt>Built</dt>
            <dd>{`${builtWords(APP_BUILD.date)} · ${APP_BUILD.commit ?? 'no commit'}`}</dd>
          </>
        )}
      </dl>
      <button className={styles.fontBtn} onClick={onCopy}>
        {COPY_LABEL[copy]}
      </button>
    </section>
  );
}

// Advanced settings sub-tab
function AdvancedSettings({
  onExport,
  onImportClick,
  onReset,
}: {
  onExport: () => void;
  onImportClick: () => void;
  onReset: () => void;
}) {
  return (
    <div>
      <AboutSection />
      <TerminalBufferControl />
      <KeepAwakeControl />
      <AgentAccountsSettings />
      <AgentCliSettings />
      <SessionSleepSetting />
      <CliUpdateRestartSetting />
      <CentralSessionsSetting />
      <VoiceCallSetting />

      <div className={styles.section}>
        <h4>Import / Export</h4>
        <p className={styles.settingsHint}>
          Export all settings to a JSON file, or import settings from a previously exported file.
        </p>
        <div className={styles.advancedActions}>
          <button className={styles.fontBtn} onClick={onExport}>
            Export Settings
          </button>
          <button className={styles.fontBtn} onClick={onImportClick}>
            Import Settings
          </button>
        </div>
      </div>

      <div className={styles.section}>
        <h4>Reset</h4>
        <p className={styles.settingsHint}>
          Reset all settings to their default values. This cannot be undone.
        </p>
        <button
          className={styles.fontBtn}
          style={{ color: 'var(--accent-red)', borderColor: 'var(--accent-red)' }}
          onClick={onReset}
        >
          Reset to Defaults
        </button>
      </div>
    </div>
  );
}
