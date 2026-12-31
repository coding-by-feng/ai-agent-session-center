/**
 * DeviceDetails — what a device's row unfolds to: what it may do here, what it did, how it last connected, its name,
 * and Remove…, the one way to end it (it was Sign out, Revoke and Remove in three places, each ending a part).
 */
import { useEffect, useId, useRef, useState } from 'react';
import Button from '@/components/ui/Button';
import NativeSelect from '@/components/ui/NativeSelect';
import TextInput from '@/components/ui/TextInput';
import { showToast } from '@/components/ui/ToastContainer';
import type { Pairings } from '@/hooks/usePairings';
import { openedComputer, removalPlan, type DeviceRow } from '@/lib/accountDeviceList';
import { deviceWords } from '@/lib/accountDevices';
import type { MessageKey } from '@/lib/i18n';
import { computersAvailable } from '@/lib/computersApi';
import { loadFullControl, setFullControl, type FullControlEntry, type PairedPhone } from '@/lib/mobilePairingApi';
import { PEER_LEVELS, setPeerLevel, type PeerComputer, type PeerLevel } from '@/lib/peerControlApi';
import { refreshComputer, useComputerControlStore } from '@/stores/computerControlStore';
import { useLanguageStore, useT } from '@/stores/languageStore';
import styles from '@/styles/modules/UserCenter.module.css';
import type { RemoteComputerCheck } from '@/types/electron';
import type { PhoneReachView } from '@/types/remoteAccess';
import { Line, SwitchLine } from './parts';
import { ago, dayOf, reason } from './words';

/** The server's cap on a name (deviceAuth MAX_LABEL). */
const MAX_NAME = 80;

export interface DeviceDetailsProps {
  id: string;
  row: DeviceRow;
  pairings: Pairings;
  peer: PeerComputer | null;
  onPeerChanged: () => void;
  check: RemoteComputerCheck | undefined;
  reach: PhoneReachView | null;
  signedIn: boolean;
  rename: (name: string) => Promise<string | null>;
  remove: () => Promise<boolean>;
  /** The row is gone: focus must land somewhere. */
  onRemoved: () => void;
}

export default function DeviceDetails(props: DeviceDetailsProps) {
  const { id, row, pairings, peer, onPeerChanged, check, reach, signedIn, rename, remove, onRemoved } = props;
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'view' | 'rename' | 'remove'>('view');
  const actions = useRef<HTMLDivElement>(null);
  const { paired } = row;
  const canRename = paired !== null || openedComputer(row) !== null;
  const plan = removalPlan(row, signedIn);

  /** Back to the buttons, on the one that was pressed. */
  const back = (index: number) => {
    setMode('view');
    requestAnimationFrame(() => actions.current?.querySelectorAll('button')[index]?.focus());
  };

  return (
    <div id={id} className={styles.details}>
      {paired && paired.fullControl !== undefined && <FullControl phone={paired} pairings={pairings} onError={setError} />}
      {peer && <PeerLines computer={peer} now={pairings.now} onChanged={onPeerChanged} onError={setError} />}
      <ThereLine row={row} online={check?.state === 'online'} />
      <LastConnection row={row} check={check} reach={reach} now={pairings.now} />
      <About row={row} />
      {error && <p className={styles.error} role="alert">{error}</p>}
      {mode === 'view' && (canRename || plan) && (
        <div className={styles.actions} ref={actions}>
          {canRename && <Button onClick={() => setMode('rename')}>{t('uc.rename')}</Button>}
          {plan && <Button variant="danger" onClick={() => setMode('remove')}>{t('uc.remove')}</Button>}
        </div>
      )}
      {mode === 'rename' && <Rename name={row.name} save={rename} onClose={() => back(0)} />}
      {mode === 'remove' && plan && (
        <RemoveConfirm row={row} plan={plan} remove={remove} onKeep={() => back(canRename ? 1 : 0)} onRemoved={onRemoved} />
      )}
    </div>
  );
}

function FullControl({ phone, pairings, onError }: { phone: PairedPhone; pairings: Pairings; onError: (message: string | null) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [entries, setEntries] = useState<FullControlEntry[] | null>(null);
  const listId = useId();
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      await work();
    } catch (err) {
      onError(reason(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SwitchLine
        title={t('uc.fullControl')}
        detail={t('uc.fullControl.hint')}
        checked={phone.fullControl === true}
        busy={busy}
        onChange={(on) => void run(async () => {
          await setFullControl(phone.id, on);
          await pairings.refresh();
        })}
      />
      {phone.fullControlUsed && (
        <Line
          title={t('uc.did')}
          detail={t('uc.did.hint')}
          under={entries && (
            <ul id={listId} className={styles.log} aria-label={t('uc.did')} tabIndex={0}>
              {entries.map((entry, i) => (
                <li key={`${entry.at}-${i}`}>
                  <time dateTime={new Date(entry.at).toISOString()}>
                    {new Date(entry.at).toLocaleString(useLanguageStore.getState().language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </time>
                  {entry.action}{entry.detail && <code>{entry.detail}</code>}
                </li>
              ))}
            </ul>
          )}
        >
          <Button
            variant="quiet"
            aria-expanded={entries !== null}
            aria-controls={entries ? listId : undefined}
            onClick={() => (entries ? setEntries(null) : void run(async () => setEntries(await loadFullControl(phone.id))))}
          >
            {t(entries ? 'uc.did.hide' : 'uc.did.show')}
          </Button>
        </Line>
      )}
    </>
  );
}

function PeerLines({ computer, now, onChanged, onError }: {
  computer: PeerComputer; now: number; onChanged: () => void; onError: (message: string | null) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const options = PEER_LEVELS.map((value) => ({ value, label: t(`uc.peer.${value}`) }));
  const save = async (change: { level?: PeerLevel; people?: PeerLevel }) => {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      await setPeerLevel(computer.computerId, change);
      onChanged();
    } catch (err) {
      onError(reason(err));
    } finally {
      setBusy(false);
    }
  };
  const used = computer.level !== 'off' || (computer.people ?? 'off') !== 'off';
  const lastRead = used && computer.lastUsedAt !== null ? t('uc.peer.lastRead', { time: ago(t, computer.lastUsedAt, now) }) : null;
  return (
    <>
      {computer.people !== undefined && (
        <Line title={t('uc.peer.people')} detail={computer.people === 'full' ? t('uc.peer.full.hint') : null}>
          <NativeSelect aria-label={t('uc.peer.people')} value={computer.people} options={options} disabled={busy} onChange={(people) => void save({ people })} />
        </Line>
      )}
      <Line title={t('uc.peer.centrals')} detail={[computer.level === 'full' ? t('uc.peer.full.hint') : null, lastRead].filter(Boolean).join(' ') || null}>
        <NativeSelect aria-label={t('uc.peer.centrals')} value={computer.level} options={options} disabled={busy} onChange={(level) => void save({ level })} />
      </Line>
    </>
  );
}

/** The other direction: what that computer's owner lets people here do there. Only its owner changes it, on that computer. */
function ThereLine({ row, online }: { row: DeviceRow; online: boolean }) {
  const t = useT();
  const id = openedComputer(row)?.id ?? null;
  const control = useComputerControlStore((s) => (id ? s.byComputer[id] : undefined));
  const refused = useComputerControlStore((s) => (id ? s.errors[id]?.code === 'not-allowed' : false));
  useEffect(() => {
    if (id && online && computersAvailable()) void refreshComputer(id);
  }, [id, online]);
  const level = control ? (control.full ? 'full' : control.level) : refused ? 'off' : null;
  if (!online || level === null) return null;
  return (
    <Line
      title={t('uc.peer.there')}
      detail={level === 'full' ? t('uc.peer.there.full') : `${t(`uc.peer.there.${level}`)} ${t('uc.peer.there.how', { device: row.name })}`}
    />
  );
}

function LastConnection({ row, check, reach, now }: {
  row: DeviceRow; check: RemoteComputerCheck | undefined; reach: PhoneReachView | null; now: number;
}) {
  const t = useT();
  const computer = openedComputer(row);
  if (row.paired === null && computer === null) return null;
  const at = Math.max(row.paired?.lastSeenAt ?? 0, computer?.lastSeenAt ?? 0);
  const path: MessageKey | null = check?.state === 'online' && check.via ? `uc.path.${check.via}` : reach?.lastPath ? `uc.path.${reach.lastPath}` : null;
  const time = ago(t, at, now);
  const when = at === 0 ? t('uc.last.none') : path ? t('uc.last.at', { path: t(path), time }) : t('uc.last.atUnknown', { time });
  const knows = reach && row.kind !== 'computer' ? t(reach.hasTailnet ? 'uc.last.tailnet' : 'uc.last.noTailnet') : null;
  return <Line title={t('uc.last')} detail={[when.charAt(0).toUpperCase() + when.slice(1), knows].filter(Boolean).join(' ')} />;
}

function About({ row }: { row: DeviceRow }) {
  const t = useT();
  const { account, paired } = row;
  const parts = [
    account ? deviceWords(account) : null,
    paired?.approvedAt ? t('uc.pairedOn', { date: dayOf(paired.approvedAt) }) : null,
    paired?.origin === 'account' && paired.accountEmail ? t('uc.viaAccount', { email: paired.accountEmail }) : null,
  ].filter(Boolean);
  return parts.length > 0 ? <Line title={t('uc.about')} detail={parts.join(' · ')} /> : null;
}

function Rename({ name, save, onClose }: { name: string; save: (name: string) => Promise<string | null>; onClose: () => void }) {
  const t = useT();
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = draft.trim();
  const ready = next !== '' && next !== name && !busy;
  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    const failed = await save(next);
    setBusy(false);
    if (failed !== null) {
      setError(failed);
      return;
    }
    showToast(t('uc.renamed', { device: next }), 'success', 3000);
    onClose();
  };
  return (
    <form className={styles.ask} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <TextInput
        aria-label={t('uc.renameTo')} value={draft} maxLength={MAX_NAME} autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}
      />
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.meActions}>
        <Button type="button" onClick={onClose}>{t('uc.cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!ready}>{t('uc.save')}</Button>
      </div>
    </form>
  );
}

function RemoveConfirm({ row, plan, remove, onKeep, onRemoved }: {
  row: DeviceRow;
  plan: NonNullable<ReturnType<typeof removalPlan>>;
  remove: () => Promise<boolean>;
  onKeep: () => void;
  onRemoved: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.querySelector('button')?.focus(); }, []);
  // Said from what this row has, so it promises nothing it won't do.
  const says = [
    plan.pairedId !== null ? t(row.kind === 'computer' ? 'uc.remove.pairedComputer' : 'uc.remove.pairedPhone') : null,
    plan.recordId !== null ? t('uc.remove.record') : null,
    plan.accountId !== null ? t('uc.remove.account') : row.accountId !== null ? t('uc.remove.notAccount') : null,
    row.paired?.origin === 'account' && row.kind !== 'computer' ? t('uc.remove.accountAgain') : t('uc.remove.again'),
  ].filter(Boolean).join(' ');
  const run = async () => {
    setBusy(true);
    if (!await remove()) {
      setBusy(false);
      return;
    }
    showToast(t('uc.removed', { device: row.name }), 'success', 3000);
    onRemoved();
  };
  return (
    <div
      className={styles.ask} role="group" aria-label={t('uc.remove.title', { device: row.name })} ref={root}
      onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onKeep(); } }}
    >
      <p className={styles.title}>{t('uc.remove.title', { device: row.name })}</p>
      <p className={styles.sub}>{says}</p>
      <div className={styles.meActions}>
        <Button disabled={busy} onClick={onKeep}>{t('uc.keep')}</Button>
        <Button variant="danger" disabled={busy} onClick={() => void run()}>{t(busy ? 'uc.remove.working' : 'uc.remove.confirm')}</Button>
      </div>
    </div>
  );
}
