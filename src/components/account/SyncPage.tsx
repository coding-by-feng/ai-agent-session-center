/**
 * SyncPage — what this computer keeps in the account, and the account itself: agenda, skill notes, export, delete,
 * and the connection details support asks for (Dec 28 2026; the Cloud account window's cards).
 */
import { useEffect, useRef, useState } from 'react';
import Button from '@/components/ui/Button';
import Field from '@/components/ui/Field';
import TextInput from '@/components/ui/TextInput';
import { useCloudAction, type CloudSession } from '@/components/resources/cloud/cloudSession';
import { cloudApi } from '@/lib/cloudApi';
import type { Translate } from '@/lib/i18n';
import { useT } from '@/stores/languageStore';
import { useSkillNotesStore } from '@/stores/skillNotesStore';
import styles from '@/styles/modules/UserCenter.module.css';
import type { AgendaSyncStatus } from '@/types/agendaSync';
import type { CloudDefaults, CloudStatus } from '@/types/cloud';
import { Chevron } from './icons';
import { Group, Line } from './parts';
import type { AccountDeletion } from './useAccountDeletion';
import type { SignIn } from './useSignIn';
import type { NotesSync } from './useNotesSync';
import { ago } from './words';

function agendaLine(t: Translate, status: AgendaSyncStatus | null, now: number): string {
  if (status === null) return t('uc.loading');
  switch (status.state) {
    case 'off': return t('uc.agenda.off');
    case 'pending':
      return status.pending > 0 ? t(status.pending === 1 ? 'uc.agenda.pending.one' : 'uc.agenda.pending', { count: status.pending }) : t('uc.agenda.starting');
    case 'synced': return status.lastSyncAt === null ? t('uc.agenda.onHere') : t('uc.agenda.syncedAt', { time: ago(t, status.lastSyncAt, now) });
    default: return status.message ?? t('uc.agenda.not');
  }
}

export interface SyncPageProps {
  session: CloudSession;
  signIn: SignIn;
  signedIn: boolean;
  agenda: AgendaSyncStatus | null;
  notes: NotesSync;
  deletion: AccountDeletion;
  now: number;
}

export default function SyncPage({ session, signIn, signedIn, agenda, notes, deletion, now }: SyncPageProps) {
  const t = useT();
  // Signed out, notes are here only while they still follow the account: this is where that stops.
  const showNotes = signedIn || notes.where === 'synced' || notes.notes.conflicts.length > 0;
  return (
    <>
      {showNotes && (
        <Group title={t('uc.sync.group')}>
          <div className={styles.box}>
            {signedIn && <Line title={t('uc.agenda')} detail={agendaLine(t, agenda, now)} />}
            <Notes sync={notes} signedIn={signedIn} />
          </div>
        </Group>
      )}
      {signedIn && (
        <Group title={t('uc.yourData')}>
          <div className={styles.box}><AccountData session={session} deletion={deletion} /></div>
        </Group>
      )}
      {!signedIn && deletion.notice && <p className={styles.sub} role="status">{deletion.notice}</p>}
      <Details session={session} signIn={signIn} />
    </>
  );
}

function Notes({ sync, signedIn }: { sync: NotesSync; signedIn: boolean }) {
  const t = useT();
  const { notes, where, busy, canStart, error, run } = sync;
  /** The counts the person is choosing by; the store keeps its own copy until the connection changes. */
  const [reviewing, setReviewing] = useState(false);
  /** The review was closed: its button comes back with the focus. */
  const [closed, setClosed] = useState(false);
  const review = reviewing ? notes.review : null;
  const elsewhere = notes.quarantined.reduce((n, p) => n + p.pending, 0);
  const says = [
    t(`uc.notes.hint.${where}`),
    where === 'synced' && notes.sync.pending > 0
      ? t(notes.sync.pending === 1 ? 'uc.notes.pending.one' : 'uc.notes.pending', { count: notes.sync.pending }) : null,
    elsewhere > 0 ? t(elsewhere === 1 ? 'uc.notes.otherAccount.one' : 'uc.notes.otherAccount', { count: elsewhere }) : null,
    notes.historyReset ? t('uc.notes.rebuilt') : null,
    notes.message,
  ].filter(Boolean).join(' ');
  const choose = (how: 'separate' | 'import') => {
    if (!review) return;
    void run(() => useSkillNotesStore.getState().useCloudNotes(how, review)).then((ok) => { if (ok) setReviewing(false); });
  };
  const under = (review || notes.conflicts.length > 0 || error) && (
    <>
      {review && (
        <div className={styles.ask} role="group" aria-label={t('uc.notes.review')}>
          <p className={styles.title}>{t('uc.notes.review')}</p>
          <p className={styles.sub}>
            {t('uc.notes.review.count', { local: review.localRecords, cloud: review.cloudRecords })} {t('uc.notes.review.how')}
          </p>
          {review.conflicts.length > 0 && <p className={styles.error}>{t('uc.notes.review.conflict')}</p>}
          {review.conflicts.map((c) => <p key={c.key} className={styles.sub}>{c.key}: {c.reason}</p>)}
          <div className={styles.meActions}>
            <Button disabled={busy} onClick={() => { setReviewing(false); setClosed(true); }}>{t('uc.cancel')}</Button>
            <Button disabled={!canStart} onClick={() => choose('separate')}>{t('uc.notes.separate')}</Button>
            <Button variant="primary" disabled={!canStart || review.conflicts.length > 0} onClick={() => choose('import')}>{t('uc.notes.combine')}</Button>
          </div>
        </div>
      )}
      {notes.conflicts.map((c) => (
        <div key={c.mutation.mutationId} className={styles.warn}>
          <div>
            <div className={styles.title}>{t('uc.notes.conflict', { name: c.mutation.key })}</div>
            <div className={styles.sub}>{t('uc.notes.conflict.hint')}</div>
          </div>
          <Button disabled={!canStart} onClick={() => void run(() => useSkillNotesStore.getState().resolveConflict(c.mutation.mutationId))}>
            {t('uc.notes.conflict.use')}
          </Button>
        </div>
      ))}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </>
  );
  return (
    <Line title={t('uc.notes')} detail={says} under={under}>
      {where === 'synced' ? (
        <Button disabled={!notes.ready || busy} onClick={() => void run(() => useSkillNotesStore.getState().useLocalNotes())}>{t('uc.notes.stop')}</Button>
      ) : signedIn && !review ? (
        <Button
          autoFocus={closed} disabled={!canStart}
          onClick={() => void run(() => useSkillNotesStore.getState().previewImport()).then((ok) => { if (ok) setReviewing(true); })}
        >
          {t('uc.notes.start')}
        </Button>
      ) : null}
    </Line>
  );
}

function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AccountData({ session, deletion }: { session: CloudSession; deletion: AccountDeletion }) {
  const t = useT();
  const action = useCloudAction();
  const email = session.status.connection?.accountEmail ?? null;
  const { step, notice, goToBrowser, stop } = deletion;
  const [kept, setKept] = useState(false);
  const [saved, setSaved] = useState<{ path: string; bytes: number } | null>(null);
  const exportData = () => {
    setSaved(null);
    action.run((binding, signal) => cloudApi.accountExport(binding, signal), setSaved);
  };
  const under = step === 'asking' && email !== null ? (
    <div className={styles.ask} role="group" aria-label={t('uc.delete.title')}>
      <p className={styles.title}>{t('uc.delete.title')}</p>
      <p className={styles.sub}>{t('uc.delete.body')}</p>
      <p className={styles.sub}>{t('uc.delete.browser', { email })}</p>
      <div className={styles.meActions}>
        <Button autoFocus onClick={() => { setKept(true); deletion.keep(); }}>{t('uc.cancel')}</Button>
        <Button variant="danger" disabled={!deletion.ready} onClick={goToBrowser}>{t('uc.delete.continue')}</Button>
      </div>
    </div>
  ) : step === 'waiting' ? (
    <div className={styles.meActions} role="status">
      <span className={styles.sub}>{t('uc.delete.waiting')}</span>
      <Button onClick={stop}>{t('uc.cancel')}</Button>
    </div>
  ) : notice ? <p className={styles.sub} role="status">{notice}</p> : null;

  return (
    <>
      <Line
        title={t('uc.export')}
        detail={saved ? t('uc.export.saved', { path: saved.path, size: sizeText(saved.bytes) }) : t('uc.export.hint')}
      >
        <Button disabled={action.busy || !action.enabled} onClick={exportData}>{t('uc.export.button')}</Button>
      </Line>
      {email !== null && (
        <Line title={t('uc.delete')} detail={t('uc.delete.hint')} under={under}>
          {step === 'idle' ? <Button variant="danger" autoFocus={kept} onClick={deletion.ask}>{t('uc.delete.button')}</Button> : null}
        </Line>
      )}
      {(action.error ?? deletion.error) && (
        <p className={`${styles.error} ${styles.under}`} role="alert">{action.error ?? deletion.error}</p>
      )}
    </>
  );
}

function Details({ session, signIn }: { session: CloudSession; signIn: SignIn }) {
  const t = useT();
  const { connection } = session.status;
  return (
    <details className={styles.disclosure} open={signIn.offered || undefined}>
      <summary><Chevron to="right" />{t('uc.details')}</summary>
      {connection && (
        <dl className={styles.facts}>
          <div><dt>{t('uc.details.backend')}</dt><dd>{connection.backendOrigin}</dd></div>
          <div><dt>{t('uc.details.account')}</dt><dd>{connection.accountId}</dd></div>
          <div><dt>{t('uc.details.name')}</dt><dd>{connection.deviceName}</dd></div>
        </dl>
      )}
      {signIn.offered ? <CodeForm onConnected={signIn.adopt} waiting={signIn.waiting} /> : (
        <p className={styles.sub}>{t(connection ? 'uc.details.signedInHint' : 'uc.cloud.unreadable')}</p>
      )}
    </details>
  );
}

function CodeForm({ onConnected, waiting }: { onConnected: (status: CloudStatus) => void; waiting: boolean }) {
  const t = useT();
  const action = useCloudAction();
  const [fields, setFields] = useState<CloudDefaults & { code: string }>({ backendUrl: '', deviceName: '', code: '' });
  const touched = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    cloudApi.defaults(controller.signal).then(
      (next) => { if (!controller.signal.aborted && !touched.current) setFields((old) => ({ ...old, ...next })); },
      () => {},
    );
    return () => controller.abort();
  }, []);
  const set = (key: keyof typeof fields) => (value: string) => {
    touched.current = true;
    setFields((old) => ({ ...old, [key]: value }));
  };
  const ready = fields.backendUrl.trim() !== '' && fields.deviceName.trim() !== '' && fields.code.trim() !== '';
  const connect = () => action.run(
    (_binding, signal) => cloudApi.connect({ backendUrl: fields.backendUrl.trim(), pairingCode: fields.code.trim(), deviceName: fields.deviceName.trim() }, signal),
    (next) => onConnected({ connection: next, state: 'connected', lastError: null }),
    true,
  );
  return (
    <form className={styles.form} onSubmit={(e) => { e.preventDefault(); if (ready) connect(); }}>
      <Field label={t('uc.details.backend')}>
        <TextInput value={fields.backendUrl} spellCheck={false} onChange={(e) => set('backendUrl')(e.target.value)} />
      </Field>
      <Field label={t('uc.details.name')}>
        <TextInput value={fields.deviceName} onChange={(e) => set('deviceName')(e.target.value)} />
      </Field>
      <Field label={t('uc.details.code')}>
        <TextInput type="password" autoComplete="off" value={fields.code} onChange={(e) => set('code')(e.target.value)} />
      </Field>
      {action.error && <p className={styles.error} role="alert">{action.error}</p>}
      <div className={styles.meActions}>
        <Button type="submit" disabled={action.busy || waiting || !ready}>{t('uc.details.connect')}</Button>
      </div>
    </form>
  );
}
