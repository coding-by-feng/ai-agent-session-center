import { lazy, Suspense, useState, useRef } from 'react';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUiStore } from '@/stores/uiStore';
import Modal from '@/components/ui/Modal';
import ThemeSettings from './ThemeSettings';
import SoundSettings from './SoundSettings';
import HookSettings from './HookSettings';
import TranslationSettings from './TranslationSettings';

import ShortcutSettings from './ShortcutSettings';
import AgentsSection from './AgentsSection';
import PowerMemorySection from './PowerMemorySection';
import TerminalHistorySection from './TerminalHistorySection';
import SettingsFileSection from './SettingsFileSection';
import AboutSection from './AboutSection';
import CentralSessionsSetting from './CentralSessionsSetting';
import VoiceCallSetting from './VoiceCallSetting';
import CliUpdateRestartSetting from './CliUpdateRestartSetting';
import { isNativeMobileApp } from '@/lib/platform';
import { IS_LITE, LITE_SETTINGS_TABS } from '@/lib/edition';
import KeepAwakeControl from './KeepAwakeControl';
import LanguageSetting from './LanguageSetting';
import { useT } from '@/stores/languageStore';
import { useSettingsFilter } from '@/hooks/useSettingsFilter';
import { useIsHostDevice } from '@/hooks/useIsHostDevice';
import type { MessageKey } from '@/lib/i18n';
import { focusSettingsTrigger, SETTINGS_TRIGGER_ATTR, useAccountOffered } from './accountOffered';
import headerStyles from '@/styles/modules/Header.module.css';
import styles from '@/styles/modules/Settings.module.css';

type SettingsTab = 'account' | 'appearance' | 'sound' | 'hooks' | 'central' | 'translation' | 'shortcuts' | 'advanced';

// Settings › Account (Dec 23 2026: the header's User Center moved here). Lazy: it carries the cloud panel.
const AccountSettings = lazy(() => import('./AccountSettings'));

// `hideInNativeApp`: HOOKS installs hooks into this Mac's CLI settings and
// SHORTCUTS needs a hardware keyboard; neither is a phone setting (AASC-17).
// CENTRAL (Central sessions, Voice calls) is this computer's own: any other device gets 404 for both, so no tab.
// ACCOUNT shows only where the account is offered (`useAccountOffered`), and never in search: it holds no settings.
const TABS: Array<{ id: SettingsTab; label: MessageKey; hideInNativeApp?: boolean }> = [
  { id: 'account', label: 'settings.tab.account' },
  { id: 'appearance', label: 'settings.tab.appearance' },
  { id: 'sound', label: 'settings.tab.sound' },
  { id: 'hooks', label: 'settings.tab.hooks', hideInNativeApp: true },
  { id: 'central', label: 'settings.tab.central' },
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
  const isHost = useIsHostDevice();
  const accountOffered = useAccountOffered();
  const visibleTabs = TABS.filter((tab) =>
    !(tab.hideInNativeApp && isNativeMobileApp()) &&
    (!IS_LITE || LITE_SETTINGS_TABS.has(tab.id)) &&
    (tab.id !== 'central' || isHost) &&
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
      {tab === 'central' && <CentralSessionsSetting />}
      {tab === 'central' && <VoiceCallSetting />}
      {tab === 'translation' && <TranslationSettings />}
      {tab === 'shortcuts' && <ShortcutSettings />}
      {tab === 'advanced' && (
        <>
          <AgentsSection />
          <PowerMemorySection />
          <TerminalHistorySection />
          <SettingsFileSection />
          <AboutSection />
        </>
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
