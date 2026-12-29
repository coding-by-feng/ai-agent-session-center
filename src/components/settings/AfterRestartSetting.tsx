/**
 * AfterRestartSetting — Settings → ADVANCED "After a restart" (Dec 29 2026); in Lite under APPEARANCE, because both act
 * on their own and Lite has no ADVANCED tab. The same two choices as the resume picker's ticks, so "Don't ask again" can
 * be taken back. Kept on this device, which is the one that reopens the sessions.
 */
import { useState } from 'react';
import { getAutoResumeAll, getContinueWorking, setAutoResumeAll, setContinueWorking } from '@/lib/restoreChoices';
import styles from '@/styles/modules/Settings.module.css';

function Choice({ label, get, set }: { label: string; get: () => boolean; set: (on: boolean) => void }) {
  const [on, setOn] = useState(get);
  return (
    <label className={styles.toggleLabel}>
      <input type="checkbox" checked={on} onChange={(e) => { set(e.target.checked); setOn(e.target.checked); }} />
      <span className={styles.toggleSwitch} />
      <span>{label}</span>
    </label>
  );
}

export default function AfterRestartSetting() {
  return (
    <div className={styles.section}>
      <h4>After a restart</h4>
      <div className={styles.toggleList}>
        <Choice label="Ask which sessions to resume" get={() => !getAutoResumeAll()} set={(on) => setAutoResumeAll(!on)} />
        <Choice label="Continue sessions that were working when AASC quit" get={getContinueWorking} set={setContinueWorking} />
      </div>
    </div>
  );
}
