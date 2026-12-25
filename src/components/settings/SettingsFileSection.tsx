/**
 * SettingsFileSection — Settings → ADVANCED "Settings file": save this window's settings to a JSON file, read one back,
 * or reset them. Only what this window keeps (appearance, sound, translation, terminal): hooks, central sessions, voice
 * keys and power settings are the server's own.
 */
import { useRef, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import { useSettingsStore, withoutRemovedSettings } from '@/stores/settingsStore';
import styles from '@/styles/modules/Settings.module.css';

const FILE_NAME = 'aasc-settings.json';
/** Kept in the store but no setting. */
const NOT_EXPORTED: ReadonlySet<string> = new Set(['autosaveVisible']);

function exportSettings(): void {
  const settings = Object.fromEntries(
    Object.entries(useSettingsStore.getState()).filter(([key, value]) => typeof value !== 'function' && !NOT_EXPORTED.has(key)),
  );
  const url = URL.createObjectURL(new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = FILE_NAME;
  a.click();
  URL.revokeObjectURL(url);
}

async function importSettings(file: File): Promise<void> {
  try {
    const read: unknown = JSON.parse(await file.text());
    if (read === null || typeof read !== 'object' || Array.isArray(read)) throw new Error('not a settings file');
    // An older file still holds removed settings, API keys among them: none of those is saved again.
    const settings = withoutRemovedSettings(read as Record<string, unknown>);
    const store = useSettingsStore.getState();
    store.loadFromDb(settings);
    for (const [key, value] of Object.entries(settings)) {
      await store.persistSetting(key, typeof value === 'object' ? JSON.stringify(value) : value);
    }
    showToast('Settings imported', 'success');
  } catch {
    showToast('Couldn’t read that file. Choose one exported from here.', 'error');
  }
}

export default function SettingsFileSection() {
  const resetDefaults = useSettingsStore((s) => s.resetDefaults);
  const fileRef = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState(false);
  return (
    <div className={styles.section}>
      <h4>Settings file</h4>
      <p className={styles.settingsHint}>
        This window’s own settings: appearance, sound, translation and terminal history. Hooks, central sessions, voice
        keys and power settings aren’t in the file, and a reset leaves them alone.
      </p>
      {asking ? (
        <div className={styles.advancedActions} role="group" aria-label="Reset settings">
          <span className={styles.resetAsk} role="alert">Reset this window’s settings? You can’t undo it.</span>
          <button
            type="button"
            className={`${styles.fontBtn} ${styles.dangerBtn}`}
            onClick={() => { resetDefaults(); setAsking(false); showToast('Settings reset', 'success'); }}
          >
            Reset settings
          </button>
          <button type="button" className={styles.fontBtn} autoFocus onClick={() => setAsking(false)}>Cancel</button>
        </div>
      ) : (
        <div className={styles.advancedActions}>
          <button type="button" className={styles.fontBtn} onClick={exportSettings}>Export</button>
          <button type="button" className={styles.fontBtn} onClick={() => fileRef.current?.click()}>Import</button>
          <button type="button" className={`${styles.fontBtn} ${styles.dangerBtn}`} onClick={() => setAsking(true)}>Reset…</button>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".json"
        hidden
        aria-label="Settings file to import"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void importSettings(file);
        }}
      />
    </div>
  );
}
