/**
 * PasskeyList — the fingerprint / face sign-ins this computer accepts (Dec 18 2026, server/passkeys.ts).
 * Inside the dashboard-password section, on this computer only. Devices add their own passkey right
 * after a password sign-in at an https address; here they are listed and removed.
 */
import { useCallback, useEffect, useState } from 'react';
import IconButton from '@/components/ui/IconButton';
import TrashIcon from '@/components/ui/TrashIcon';
import { showToast } from '@/components/ui/ToastContainer';
import { listPasskeys, removePasskey, type PasskeySummary } from '@/lib/passkeyClient';
import styles from '@/styles/modules/DashboardPassword.module.css';

function added(at: number): string {
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export default function PasskeyList() {
  /** Null while loading or when the server can't say: nothing shows. */
  const [passkeys, setPasskeys] = useState<PasskeySummary[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void listPasskeys().then((list) => { if (live) setPasskeys(list); });
    return () => { live = false; };
  }, []);

  const remove = useCallback(async (passkey: PasskeySummary) => {
    setBusy(passkey.id);
    const ok = await removePasskey(passkey.id);
    setBusy(null);
    if (ok) {
      setPasskeys((list) => (list ?? []).filter((p) => p.id !== passkey.id));
      showToast(`${passkey.label} can no longer sign in with a fingerprint or face.`, 'success');
    } else {
      showToast('Couldn’t remove that passkey. Try again.', 'error');
    }
  }, []);

  if (passkeys === null) return null;

  return (
    <div className={styles.passkeys} aria-label="Fingerprint and face sign-in">
      <span className={styles.label}>Fingerprint / face sign-in</span>
      {passkeys.length === 0 ? (
        <p className={styles.hint}>
          None yet. Sign in with the password on a laptop, iPad or phone at an https address (such as Tailscale’s), then choose Set up.
        </p>
      ) : (
        <ul className={styles.passkeyRows}>
          {passkeys.map((p) => (
            <li key={p.id} className={styles.passkeyRow}>
              <span className={styles.passkeyName}>{p.label}</span>
              <span className={styles.passkeyMeta} title={p.rpId}>{p.rpId} · {added(p.createdAt)}</span>
              <IconButton label="Remove" ariaLabel={`Remove ${p.label}`} tone="danger" size="sm" onClick={() => void remove(p)} disabled={busy === p.id}>
                <TrashIcon />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
