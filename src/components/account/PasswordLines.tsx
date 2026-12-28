/**
 * PasswordLines — how other devices sign in to this computer: the dashboard password, and each fingerprint or face
 * sign-in made with it (Nov 27 / Dec 18 2026; the header panel's DashboardPassword and PasskeyList).
 */
import { useCallback, useEffect, useId, useState, type ChangeEvent, type FormEvent } from 'react';
import Button from '@/components/ui/Button';
import Field from '@/components/ui/Field';
import TextInput from '@/components/ui/TextInput';
import { showToast } from '@/components/ui/ToastContainer';
import { authFetch, AUTH_SESSION_EVENT } from '@/hooks/useAuth';
import { listPasskeys, removePasskey, type PasskeySummary } from '@/lib/passkeyClient';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/UserCenter.module.css';
import { Line } from './parts';
import { dayOf } from './words';

type Fields = { current: string; next: string; confirm: string };
const EMPTY: Fields = { current: '', next: '', confirm: '' };

export interface PasswordLinesProps {
  /** Null until the server says. */
  enabled: boolean | null;
  onEnabled: () => void;
}

export default function PasswordLines({ enabled, onEnabled }: PasswordLinesProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  /** The form was closed: its button comes back with the focus. */
  const [closed, setClosed] = useState(false);
  if (enabled === null) return <Line title={t('uc.pw')} detail={t('uc.loading')} />;
  return (
    <>
      <Line
        title={t('uc.pw')}
        detail={t(enabled ? 'uc.pw.on' : 'uc.pw.off')}
        under={open && <PasswordForm enabled={enabled} onClose={() => { setOpen(false); setClosed(true); }} onSaved={onEnabled} />}
      >
        {open ? null : <Button autoFocus={closed} onClick={() => setOpen(true)}>{t(enabled ? 'uc.pw.change' : 'uc.pw.set')}</Button>}
      </Line>
      {enabled && !open && <Passkeys />}
    </>
  );
}

function PasswordForm({ enabled, onClose, onSaved }: { enabled: boolean; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ruleId = useId();
  const set = (key: keyof Fields) => (e: ChangeEvent<HTMLInputElement>) => {
    const { value } = e.currentTarget;
    setFields((old) => ({ ...old, [key]: value }));
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (fields.next !== fields.confirm) {
      setError(t('uc.pw.mismatch'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch('/api/auth/password', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(enabled ? { current: fields.current, password: fields.next } : { password: fields.next }),
      });
      const data = (await res.json().catch(() => null)) as { success?: boolean; error?: string; expiresIn?: number } | null;
      if (!res.ok || !data?.success) {
        setError(data?.error ?? t('uc.pw.failed'));
        return;
      }
      document.dispatchEvent(new CustomEvent(AUTH_SESSION_EVENT, { detail: { expiresIn: data.expiresIn } }));
      showToast(t(enabled ? 'uc.pw.changed' : 'uc.pw.saved'), 'success');
      onSaved();
      onClose();
    } catch {
      setError(t('uc.pw.failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} aria-describedby={ruleId}>
      {enabled && (
        <Field label={t('uc.pw.current')}>
          <TextInput type="password" autoComplete="current-password" value={fields.current} onChange={set('current')} required autoFocus />
        </Field>
      )}
      <Field label={t('uc.pw.new')}>
        <TextInput type="password" autoComplete="new-password" value={fields.next} onChange={set('next')} required autoFocus={!enabled} />
      </Field>
      <Field label={t('uc.pw.confirm')}>
        <TextInput type="password" autoComplete="new-password" value={fields.confirm} onChange={set('confirm')} required />
      </Field>
      <p id={ruleId} className={styles.sub}>{t('uc.pw.rule')} {t(enabled ? 'uc.pw.changeNote' : 'uc.pw.setNote')}</p>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.meActions}>
        <Button type="button" onClick={onClose} disabled={busy}>{t('uc.cancel')}</Button>
        <Button type="submit" variant="primary" disabled={busy || !fields.next || !fields.confirm || (enabled && !fields.current)}>
          {t(enabled ? 'uc.pw.change' : 'uc.pw.set')}
        </Button>
      </div>
    </form>
  );
}

function Passkeys() {
  const t = useT();
  /** Null while loading, or when the server can't say: nothing shows. */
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
    if (ok) setPasskeys((list) => (list ?? []).filter((p) => p.id !== passkey.id));
    showToast(t(ok ? 'uc.passkey.removed' : 'uc.passkey.failed', { device: passkey.label }), ok ? 'success' : 'error');
  }, [t]);
  if (passkeys === null) return null;
  if (passkeys.length === 0) return <Line title={t('uc.passkey.none')} detail={t('uc.passkey.none.hint')} />;
  return (
    <>
      {passkeys.map((p) => (
        <Line key={p.id} title={p.label} detail={t('uc.passkey', { date: dayOf(p.createdAt), site: p.rpId })}>
          <Button
            variant="quiet" disabled={busy === p.id}
            aria-label={t('uc.passkey.removeNamed', { device: p.label })}
            onClick={() => void remove(p)}
          >
            {t('uc.passkey.remove')}
          </Button>
        </Line>
      ))}
    </>
  );
}
