/**
 * LanguageSetting — Settings → Appearance → Language (desktop panel; the phone has its own rows in
 * More → Settings → Appearance). Every option is named in its own language, and the heading keeps
 * the English word beside the translated one, so someone who switched to a language they can't
 * read can still find the way back.
 */
import NativeSelect, { type NativeSelectOption } from '@/components/ui/NativeSelect';
import { LANGUAGES, languageHeading, languageName, resolveLanguage, type LanguageChoice } from '@/lib/i18n';
import { useLanguageStore, useT } from '@/stores/languageStore';
import styles from '@/styles/modules/Settings.module.css';

export default function LanguageSetting() {
  const t = useT();
  const choice = useLanguageStore((s) => s.choice);
  const language = useLanguageStore((s) => s.language);
  const setChoice = useLanguageStore((s) => s.setChoice);
  const heading = languageHeading(t, language);
  const options: NativeSelectOption<LanguageChoice>[] = [
    { value: 'system', label: t('settings.language.system', { name: languageName(resolveLanguage('system')) }) },
    ...LANGUAGES.map((l) => ({ value: l.id, label: l.name })),
  ];
  return (
    <div className={styles.section}>
      <h4 id="settings-language">{heading}</h4>
      <NativeSelect
        aria-labelledby="settings-language"
        value={choice}
        onChange={(next) => void setChoice(next)}
        options={options}
      />
      <p className={styles.languageHint}>{t('settings.language.hint')}</p>
    </div>
  );
}
