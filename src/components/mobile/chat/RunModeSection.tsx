/**
 * RunModeSection — Claude's run modes at the top of the model sheet (AA, Dec 24 2026). A tap selects, like a model;
 * Apply switches. Bypass permissions is its own action: Claude must restart for it, so it asks first. The phone app
 * can't turn it on.
 */
import { useState } from 'react';
import { ConfirmSheet, ListRow, ListSection } from '../kit';
import { SuccessIcon } from '../kit/kitIcons';
import { restartInBypass } from '@/lib/chat/runModeApi';
import { isNativeMobileApp } from '@/lib/platform';
import { RUN_MODES, type RunModeId, type SwitchableMode } from '@/lib/runMode';
import { showToast } from '@/components/ui/ToastContainer';
import styles from '@/styles/modules/mobile/ComposerSheets.module.css';

export interface RunModeSectionProps {
  sessionId: string;
  /** The mode shown with a check: the picked one, else the running one. */
  mode: RunModeId | null;
  /** The mode it runs in now. */
  current: RunModeId | null;
  onPick: (mode: SwitchableMode) => void;
  /** The session is restarting in bypass: the sheet has nothing left to do. */
  onRestarted: () => void;
}

export default function RunModeSection({ sessionId, mode, current, onPick, onRestarted }: RunModeSectionProps) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const restart = async () => {
    if (busy) return;
    setBusy(true);
    const reply = await restartInBypass(sessionId);
    setBusy(false);
    setAsking(false);
    if (!reply.ok) { showToast(reply.error, 'error'); return; }
    onRestarted();
  };

  return (
    <>
      <ListSection header="Run mode">
        {RUN_MODES.map(({ id, label, note }) => {
          const bypass = id === 'bypassPermissions';
          return (
            <ListRow
              key={id}
              title={label}
              subtitle={note}
              trailing={mode === id ? <span className={styles.check} aria-label="Current"><SuccessIcon /></span> : null}
              disabledReason={bypass && current !== id && isNativeMobileApp() ? 'Turn it on from your Mac' : undefined}
              onClick={() => {
                if (id !== 'bypassPermissions') onPick(id);
                else if (current !== id) setAsking(true);
              }}
            />
          );
        })}
      </ListSection>
      <ConfirmSheet
        open={asking}
        title="Restart in Bypass permissions?"
        message="Claude restarts and continues this conversation. Anything it is doing now stops. After that it changes files and runs commands without asking."
        confirmLabel="Restart"
        danger
        busy={busy}
        onConfirm={() => void restart()}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
