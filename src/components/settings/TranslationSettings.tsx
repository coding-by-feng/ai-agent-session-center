/**
 * TranslationSettings — settings tab for the select-to-translate feature.
 *
 * Configures:
 *   - The language it answers in (AnswerLanguagePicker; the device's own until one is picked)
 *   - Trigger mode (auto on selection / hold Alt / disabled)
 *
 * No API keys live here — translation reuses the user's existing CLI auth.
 */
import { useSettingsStore } from '@/stores/settingsStore';
import Button from '@/components/ui/Button';
import AnswerLanguagePicker from '@/components/translate/AnswerLanguagePicker';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/Settings.module.css';

/** A vertical list of mutually-exclusive radio options. */
function RadioGroup<T extends string>({ name, value, options, onChange }: {
  name: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      {options.map((opt) => (
        <label key={opt.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <input
            type="radio"
            name={name}
            value={opt.id}
            checked={value === opt.id}
            onChange={() => onChange(opt.id)}
          />
          <span>{opt.label}</span>
        </label>
      ))}
    </div>
  );
}

const ATTACH_FILE_OPTIONS = [
  { id: 'ask', label: 'Ask, then remember my choice' },
  { id: 'always', label: 'Always attach the file path' },
  { id: 'never', label: 'Never attach the file path' },
] as const;

const TRIGGER_OPTIONS = [
  { id: 'auto', label: 'Auto — show on every selection' },
  { id: 'alt', label: 'Hold ⌥ + select' },
  { id: 'off', label: 'Disabled' },
] as const;

const SPAWN_TARGET_OPTIONS = [
  { id: 'window', label: 'Its own window — draggable to another monitor' },
  { id: 'docked', label: 'Docked panel inside the app' },
] as const;

interface TranslationSettingsProps {
  /**
   * The phone's Translation (AASC-20): no "where the result opens" (a phone
   * has no windows to open it in) and no "Hold ⌥" trigger (no modifier keys).
   */
  phone?: boolean;
}

export default function TranslationSettings({ phone = false }: TranslationSettingsProps) {
  const t = useT();
  const picked = useSettingsStore((s) => s.answerLanguages.length > 0);
  const followSystem = useSettingsStore((s) => s.followSystemLanguages);
  const enabled = useSettingsStore((s) => s.translationEnabled);
  const trigger = useSettingsStore((s) => s.translationTrigger);
  const inheritContext = useSettingsStore((s) => s.translationInheritContext);
  const setEnabled = useSettingsStore((s) => s.setTranslationEnabled);
  const setTrigger = useSettingsStore((s) => s.setTranslationTrigger);
  const setInheritContext = useSettingsStore((s) => s.setTranslationInheritContext);
  const attachFilePath = useSettingsStore((s) => s.explainAttachFilePath);
  const setAttachFilePath = useSettingsStore((s) => s.setExplainAttachFilePath);
  const spawnTarget = useSettingsStore((s) => s.selectionSpawnTarget);
  const setSpawnTarget = useSettingsStore((s) => s.setSelectionSpawnTarget);

  return (
    <div>
      <div className={styles.section}>
        <h4>Select-to-Translate</h4>
        <p className={styles.settingsHint}>
          {phone
            ? <>Select text in a session&rsquo;s Chat, Terminal or a project file and tap Ask AI to open a small popup that forks a new</>
            : <>Select text in the terminal or in a markdown file to open a small popup that forks a new</>}
          {' '}AI session that explains, translates or answers a question about it. No extra API key is required —
          translation reuses your existing CLI authentication.
        </p>

        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span>Enable translation popup</span>
        </label>
      </div>

      <div className={styles.section}>
        <h4>{t('popup.settings.languages')}</h4>
        <p className={styles.settingsHint}>{t('popup.settings.languages.hint')}</p>
        <div style={{ maxWidth: 480 }}>
          <AnswerLanguagePicker touch={phone} showLabel={false} />
        </div>
        {picked && (
          <Button size="sm" onClick={followSystem} className={styles.followSystem}>{t('popup.settings.system')}</Button>
        )}
      </div>

      <div className={styles.section}>
        <h4>Conversation context</h4>
        <p className={styles.settingsHint}>
          When enabled, <strong>all</strong> AI-popup modes (explain, translate,
          define, custom) fork the origin session
          (<code>claude --resume &lt;id&gt; --fork-session</code> / <code>codex fork</code>)
          so the AI can ground its answer in the prior conversation. When disabled,
          popups start fresh.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <input
            type="checkbox"
            checked={inheritContext}
            onChange={(e) => setInheritContext(e.target.checked)}
          />
          <span>Inherit conversation context for AI popups</span>
        </label>
      </div>

      <div className={styles.section}>
        <h4>Attach file path (explain)</h4>
        <p className={styles.settingsHint}>
          When you use an &ldquo;Explain&rdquo; mode on a selection inside an open file,
          optionally include that file&rsquo;s path in the prompt so the AI knows the
          source. Only applies in the file viewer — terminal selections have no file.
          &ldquo;Ask&rdquo; prompts once, then remembers your choice (change it here anytime).
        </p>
        <RadioGroup
          name="explain-attach-file"
          value={attachFilePath}
          options={ATTACH_FILE_OPTIONS}
          onChange={setAttachFilePath}
        />
      </div>

      {!phone && (
      <div className={styles.section}>
        <h4>Where the result opens</h4>
        <p className={styles.settingsHint}>
          After you click Explain, Translate, or a custom prompt, where the new AI session
          appears. &ldquo;Its own window&rdquo; opens a real OS window straight away, so you can
          move it to a second monitor without docking it first. If a separate window can&rsquo;t
          be opened (popup blocked, or the desktop app needs a restart), it falls back to the
          docked panel so the session is never left running with nowhere to see it.
        </p>
        <RadioGroup
          name="selection-spawn-target"
          value={spawnTarget}
          options={SPAWN_TARGET_OPTIONS}
          onChange={setSpawnTarget}
        />
      </div>
      )}

      <div className={styles.section}>
        <h4>Trigger</h4>
        <p className={styles.settingsHint}>
          {phone ? (
            <>When the popup should appear: &ldquo;Auto&rdquo; shows it on every selection.</>
          ) : (
            <>
              When the popup should appear. &ldquo;Auto&rdquo; shows it on every selection;
              &ldquo;Hold ⌥&rdquo; only shows the popup if the Alt/Option key was held.
            </>
          )}
        </p>
        <RadioGroup
          name="trans-trigger"
          value={trigger}
          // A phone has no ⌥ to hold; the option stays only while it is the one set.
          options={phone && trigger !== 'alt' ? TRIGGER_OPTIONS.filter((o) => o.id !== 'alt') : TRIGGER_OPTIONS}
          onChange={setTrigger}
        />
      </div>
    </div>
  );
}
