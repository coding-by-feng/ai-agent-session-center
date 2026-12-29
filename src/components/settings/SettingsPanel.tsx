import { lazy, Suspense, useState, useRef, type KeyboardEvent } from 'react';
import { useSettingsStore } from '@/stores/settingsStore';
import { useUiStore, type SettingsTab } from '@/stores/uiStore';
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
import AfterRestartSetting from './AfterRestartSetting';
import CliUpdateRestartSetting from './CliUpdateRestartSetting';
import { isNativeMobileApp } from '@/lib/platform';
import { IS_LITE, LITE_SETTINGS_TABS } from '@/lib/edition';
import KeepAwakeControl from './KeepAwakeControl';
import LanguageSetting from './LanguageSetting';
import { useT } from '@/stores/languageStore';
import { useSettingsFilter } from '@/hooks/useSettingsFilter';
import { useIsHostDevice } from '@/hooks/useIsHostDevice';
import type { MessageKey } from '@/lib/i18n';
import { focusSettingsTrigger, SETTINGS_TRIGGER_ATTR, useAccountOffered, useUserCenterOffered } from './accountOffered';
import headerStyles from '@/styles/modules/Header.module.css';
import styles from '@/styles/modules/Settings.module.css';

// Settings › Account: the User Center (Dec 28 2026). Lazy: it carries the cloud panel.
const UserCenter = lazy(() => import('@/components/account/UserCenter'));

// `hideInNativeApp`: HOOKS installs hooks into this Mac's CLI settings and
// SHORTCUTS needs a hardware keyboard; neither is a phone setting (AASC-17).
// CENTRAL (Central sessions, Voice calls) is this computer's own: any other device gets 404 for both, so no tab.
// ACCOUNT is this computer's own window only (`useUserCenterOffered`). Without an account to offer (Lite, a hosted
// dashboard) it is called Devices: the same page, less the sign-in.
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
  const activeTab = useUiStore((s) => s.settingsTab);
  const setActiveTab = useUiStore((s) => s.setSettingsTab);
  const setUserCenterView = useUiStore((s) => s.setUserCenterView);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const shownCount = useSettingsFilter(resultsRef, searching ? query : '', styles.section, 'data-settings-tab');
  const t = useT();
  const autosaveVisible = useSettingsStore((s) => s.autosaveVisible);
  const isHost = useIsHostDevice();
  // Only a window on this computer reopens its sessions.
  const reopensHere = isHost && !isNativeMobileApp();
  const accountOffered = useAccountOffered();
  const centerOffered = useUserCenterOffered();
  const tabLabel = (tab: { id: SettingsTab; label: MessageKey }) => t(tab.id === 'account' && !accountOffered ? 'uc.tab' : tab.label);
  const visibleTabs = TABS.filter((tab) =>
    !(tab.hideInNativeApp && isNativeMobileApp()) &&
    (!IS_LITE || LITE_SETTINGS_TABS.has(tab.id)) &&
    (tab.id !== 'central' || isHost) &&
    (tab.id !== 'account' || centerOffered));
  // The tab last used opens again; one no longer shown (the account went away) falls back to Appearance.
  const shownTab: SettingsTab = visibleTabs.some((tab) => tab.id === activeTab) ? activeTab : 'appearance';
  const showTab = (tab: SettingsTab) => {
    // Its own tab leads back to the User Center's first page, as a tab does.
    if (tab === 'account') setUserCenterView('home');
    setActiveTab(tab);
  };
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = visibleTabs.findIndex((tab) => tab.id === shownTab);
    const last = visibleTabs.length - 1;
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    showTab(visibleTabs[to].id);
    tabsRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  const tabContent = (tab: SettingsTab) => (
    <>
      {tab === 'account' && <Suspense fallback={null}><UserCenter searching={searching} /></Suspense>}
      {/* Language leads Appearance (Dec 10 2026): Lite keeps this tab, so Lite gets it too. */}
      {tab === 'appearance' && <LanguageSetting />}
      {tab === 'appearance' && <ThemeSettings />}
      {/* Lite has no ADVANCED tab, and "Always" acts on its own: its off switch lives here. */}
      {tab === 'appearance' && IS_LITE && <KeepAwakeControl />}
      {/* The CLI-update restart acts on its own too (Dec 2 2026): Lite's off switch is here as well. */}
      {tab === 'appearance' && IS_LITE && <CliUpdateRestartSetting />}
      {/* So does going on after a restart (Dec 29 2026). */}
      {tab === 'appearance' && IS_LITE && reopensHere && <AfterRestartSetting />}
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
          {reopensHere && <AfterRestartSetting />}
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
          <div className={styles.tabs} role="tablist" aria-label={t('settings.title')} ref={tabsRef} onKeyDown={onTabKey}>
            {visibleTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`settings-tab-${tab.id}`}
                aria-selected={shownTab === tab.id}
                aria-controls="settings-tab-panel"
                tabIndex={shownTab === tab.id ? 0 : -1}
                className={`${styles.tab}${shownTab === tab.id ? ` ${styles.active}` : ''}`}
                onClick={() => showTab(tab.id)}
              >
                {tabLabel(tab)}
              </button>
            ))}
          </div>
        )}

        {/* Tab Content: one tab, or while searching every tab under its name, filtered (useSettingsFilter) */}
        <div
          ref={resultsRef}
          className={styles.tabBody}
          {...(searching ? {} : { id: 'settings-tab-panel', role: 'tabpanel', 'aria-labelledby': `settings-tab-${shownTab}` })}
        >
          {searching
            ? visibleTabs.map((tab) => (
              <section key={tab.id} data-settings-tab={tab.id} aria-label={tabLabel(tab)}>
                <h3 className={styles.searchTabName}>{tabLabel(tab)}</h3>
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
