/**
 * SettingsScreen — More → Settings and each of its pages (AASC-47), every one
 * a pushed screen:
 *
 *   Appearance     the desktop's ten themes (light or dark comes with each), text size
 *   Notifications  which sessions may notify this phone (mute = no pushes, no sounds)
 *   Voice          read aloud: the Google key, voices and speed (VoiceSettings)
 *   Translation    today's phone section
 *   Advanced       your Mac's agent CLIs and their update (confirms), Reset to defaults (confirms)
 *
 * Every setting here is this phone's own (settingsStore keeps them in this
 * phone's storage), except a session's notifications, which are the session's.
 * Hooks, shortcuts and import / export stay on the Mac (AASC-20).
 */
import { lazy, Suspense, useCallback, useMemo, useState, type CSSProperties } from 'react';
import { Banner, Button, ConfirmSheet, EmptyState, ListRow, ListSection, Screen } from '../kit';
import { SettingsRows } from './MoreScreen';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import { useSettingsStore, THEMES, type ThemeName } from '@/stores/settingsStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { showToast } from '@/components/ui/ToastContainer';
import { PHONE_TEXT_SCALES, phoneTextScaleLabel, setPhoneTextScale, stepPhoneTextScale, usePhoneTextScale } from '@/lib/chat/phoneAppearance';
import { phonePalette } from '@/lib/chat/phoneThemes';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { isNativeMobileApp } from '@/lib/platform';
import { nativeShellHomeUrl } from '@/lib/chat/thisPhone';
import { useSessionActions } from './info/useSessionActions';
import VoiceSettings from './VoiceSettings';
import AgentClisSection from './AgentClisSection';
import { useLanguageStore, useT } from '@/stores/languageStore';
import { LANGUAGES, languageHeading, languageName, resolveLanguage, type LanguageChoice, type MessageKey } from '@/lib/i18n';
import styles from '@/styles/modules/mobile/MoreScreens.module.css';

const TranslationSettings = lazy(() => import('@/components/settings/TranslationSettings'));

export type SettingsPage = 'settings' | 'appearance' | 'notifications' | 'voice' | 'translation' | 'advanced';

const TITLES: Record<SettingsPage, MessageKey> = {
  settings: 'phone.settings.settings',
  appearance: 'phone.settings.appearance',
  notifications: 'phone.settings.notifications',
  voice: 'phone.settings.voice',
  translation: 'phone.settings.translation',
  advanced: 'phone.settings.advanced',
};

const SCALE_MIN = PHONE_TEXT_SCALES[0];
const SCALE_MAX = PHONE_TEXT_SCALES[PHONE_TEXT_SCALES.length - 1];

/** A theme in miniature: its background, two lines of its text and its accent, as the phone draws them. */
function ThemeSwatch({ name }: { name: ThemeName }) {
  const p = phonePalette(name);
  const vars = { '--sw-bg': p.bg, '--sw-text': p.text, '--sw-accent': p.accent } as CSSProperties;
  return (
    <span className={styles.themeSwatch} style={vars} data-swatch="" aria-hidden="true">
      <span className={styles.themeSwatchAccent} />
    </span>
  );
}

/**
 * Language (Dec 10 2026): this phone's own, like its theme. Each language is named in itself, and the
 * header keeps the English word beside the translated one so a wrong pick can be undone.
 */
function LanguageSection() {
  const t = useT();
  const choice = useLanguageStore((s) => s.choice);
  const language = useLanguageStore((s) => s.language);
  const setChoice = useLanguageStore((s) => s.setChoice);
  const header = languageHeading(t, language);
  const rows: Array<{ value: LanguageChoice; title: string }> = [
    { value: 'system', title: t('settings.language.system', { name: languageName(resolveLanguage('system')) }) },
    ...LANGUAGES.map((l) => ({ value: l.id, title: l.name })),
  ];
  const selectedWord = t('phone.settings.selected');
  return (
    <ListSection header={header} footer={t('settings.language.hint')}>
      {rows.map((row) => {
        const selected = choice === row.value;
        return (
          <ListRow
            key={row.value}
            title={row.title}
            value={selected ? selectedWord : undefined}
            ariaLabel={`${row.title}${selected ? `, ${selectedWord}` : ''}`}
            onClick={() => void setChoice(row.value)}
          />
        );
      })}
    </ListSection>
  );
}

function AppearancePage() {
  const themeName = useSettingsStore((s) => s.themeName);
  const setThemeName = useSettingsStore((s) => s.setThemeName);
  const [scale, setScale] = usePhoneTextScale();
  return (
    <>
      <LanguageSection />
      <ListSection header="Theme" footer="Colours for the whole app on this phone, its terminal included. Light or dark comes with the theme. Your Mac keeps its own.">
        {THEMES.map((t) => {
          const selected = themeName === t.name;
          const scheme = phonePalette(t.name).scheme;
          return (
            <ListRow
              key={t.name}
              leading={<ThemeSwatch name={t.name} />}
              title={t.label}
              subtitle={scheme === 'dark' ? 'Dark' : 'Light'}
              value={selected ? 'Selected' : undefined}
              ariaLabel={`${t.label}, ${scheme}${selected ? ', selected' : ''}`}
              onClick={() => setThemeName(t.name)}
            />
          );
        })}
      </ListSection>
      <ListSection header="Text size" footer="The size of the app’s text on this phone. The terminal sizes its own text: pinch it to zoom.">
        <li className={styles.stepperRow}>
          <span className={styles.stepperValue}>{phoneTextScaleLabel(scale)}</span>
          <span className={styles.stepperButtons}>
            <Button small onClick={() => setScale(stepPhoneTextScale(scale, -1))} disabledReason={scale <= SCALE_MIN ? 'Smallest already.' : undefined} aria-label="Smaller text">A−</Button>
            <Button small onClick={() => setScale(stepPhoneTextScale(scale, 1))} disabledReason={scale >= SCALE_MAX ? 'Largest already.' : undefined} aria-label="Larger text">A+</Button>
          </span>
        </li>
      </ListSection>
    </>
  );
}

function NotificationsPage() {
  const sessions = useSessionStore((s) => s.sessions);
  const { setNotifications } = useSessionActions();
  const live = useMemo(
    () => [...sessions.values()].filter((s) => s.status !== 'ended' && !s.isFloating).sort((a, b) => sessionDisplayTitle(a).localeCompare(sessionDisplayTitle(b))),
    [sessions],
  );
  const inApp = isNativeMobileApp();
  const shellHome = nativeShellHomeUrl();
  const snapshotReceived = useWsStore((s) => s.snapshotReceived);
  const connected = useWsStore((s) => s.connected);
  return (
    <>
      <div className={styles.banner}>
        <Banner tone="info" title={inApp ? 'Push notifications are set in the app' : 'Push notifications come with the AASC app'}>
          {inApp
            ? 'Whether this phone gets notifications at all is in the AASC app’s own settings. Here you choose which sessions may send them.'
            : 'A phone browser can’t receive AASC’s notifications. Here you choose which sessions notify the devices that can.'}
        </Banner>
      </div>
      {inApp && shellHome && (
        <ListSection label="The app’s settings">
          <ListRow title="Open the app’s settings" subtitle="Notifications, lock, paired Macs" chevron onClick={() => window.location.assign(shellHome)} />
        </ListSection>
      )}
      {live.length === 0 && !snapshotReceived ? (
        <EmptyState live title={connected ? 'Loading sessions…' : 'Connecting to your Mac…'} />
      ) : live.length === 0 ? (
        <EmptyState title="No live sessions" message="Sessions you can see show up here, each with its own switch." />
      ) : (
        <ListSection header="Sessions" footer="Off mutes a session everywhere: no pushes and no sounds from it.">
          {live.map((s) => (
            <ListRow
              key={s.sessionId}
              title={sessionDisplayTitle(s)}
              subtitle={s.projectName}
              toggle={{ checked: !s.muted, onChange: (on) => setNotifications(s, on) }}
              ariaLabel={`Notifications from ${sessionDisplayTitle(s)}`}
            />
          ))}
        </ListSection>
      )}
    </>
  );
}

function AdvancedPage() {
  const resetDefaults = useSettingsStore((s) => s.resetDefaults);
  const [confirming, setConfirming] = useState(false);
  const cancel = useCallback(() => setConfirming(false), []);
  return (
    <>
      <AgentClisSection />
      <ListSection header="Reset" footer="Every setting on this phone goes back to its default: theme, voice, translation and the voice key saved here. Your Mac’s settings are not touched.">
        <ListRow title="Reset to defaults" destructive onClick={() => setConfirming(true)} />
      </ListSection>
      <ConfirmSheet
        open={confirming}
        title="Reset all settings?"
        message="Every setting on this phone goes back to its default, the voice key included. This cannot be undone."
        confirmLabel="Reset"
        danger
        onConfirm={() => {
          resetDefaults();
          setPhoneTextScale(1);
          setConfirming(false);
          showToast('Settings reset to defaults', 'info');
        }}
        onCancel={cancel}
      />
    </>
  );
}

export default function SettingsScreen({ page = 'settings' }: { page?: SettingsPage }) {
  const pop = usePhoneNavStore((s) => s.pop);
  const autosaveVisible = useSettingsStore((s) => s.autosaveVisible);
  const t = useT();
  let body;
  if (page === 'appearance') body = <AppearancePage />;
  else if (page === 'notifications') body = <NotificationsPage />;
  else if (page === 'advanced') body = <AdvancedPage />;
  else if (page === 'voice') body = <VoiceSettings />;
  else if (page === 'translation') {
    body = (
      <div className={styles.legacy}>
        <Suspense fallback={<EmptyState live title="Loading…" />}>
          <TranslationSettings phone />
        </Suspense>
      </div>
    );
  } else {
    body = (
      <ListSection label="Settings" footer="These settings belong to this phone.">
        <SettingsRows />
      </ListSection>
    );
  }
  return (
    <Screen
      title={t(TITLES[page])}
      onBack={pop}
      backLabel={page === 'settings' ? 'Back to More' : 'Back'}
      testId={`phone-more-${page}`}
    >
      {body}
      <p className={styles.saved} role="status">{autosaveVisible ? 'Saved' : ''}</p>
    </Screen>
  );
}
