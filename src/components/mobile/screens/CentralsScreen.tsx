/**
 * CentralsScreen — More → Your Mac → Central sessions (Dec 24 2026): start one, open or stop one, and what they and
 * other sessions may do. Needs Full control. A central started here is shared with your phones, like any session a
 * phone starts; one that isn't shared is listed by name, and can be stopped but not opened.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, ConfirmSheet, EmptyState, ListRow, ListSection, Screen, Sheet } from '../kit';
import { FullControlGate } from '../FullControlCard';
import ChoiceRow, { type Choice } from './ChoiceRow';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import { useSessionStore } from '@/stores/sessionStore';
import { showToast } from '@/components/ui/ToastContainer';
import { sessionPath } from '@/lib/chat/phoneRoutes';
import type { BuiltinSeatId, CentralSummary, EverySessionReach } from '@/types/central';
import {
  CENTRALS_ON, EVERY_SESSION, readCentrals, readGrants, removeGrant, startCentral, stopCentral, useMacSetting, type CentralCli, type CentralGrant,
} from '@/lib/macSettings';
import styles from '@/styles/modules/mobile/AccountsPage.module.css';

const FIT = ['fit'] as const;
const SEATS: readonly { seat: BuiltinSeatId; title: string; does: string }[] = [
  { seat: 'global', title: 'Global', does: 'Sees and drives all your sessions' },
  { seat: 'agenda', title: 'Agenda', does: 'Your agenda only' },
  { seat: 'cleanup', title: 'Cleanup', does: 'Suggests which sessions to close' },
];
const CLIS: readonly { cli: CentralCli; label: string }[] = [
  { cli: 'claude', label: 'Claude' }, { cli: 'codex', label: 'Codex' }, { cli: 'opencode', label: 'OpenCode' },
];
const REACHES: readonly Choice<EverySessionReach>[] = [
  { value: 'self', label: 'Itself' }, { value: 'project', label: 'Its project' }, { value: 'all', label: 'Every session' },
];
const cliLabel = (cli: CentralCli): string => CLIS.find((c) => c.cli === cli)?.label ?? cli;
const lastPart = (path: string | null): string => path?.split('/').filter(Boolean).pop() ?? '';
const errorText = (e: unknown): string => (e instanceof Error ? e.message : 'That didn’t work. Try again.');

function nameOf(c: CentralSummary): string {
  const seat = SEATS.find((s) => s.seat === c.builtin)?.title;
  if (c.kind === 'project') return `Project: ${lastPart(c.scopeRef)}`;
  return c.name ?? seat ?? (c.kind === 'room' ? 'Room' : 'Global');
}

interface Lists { centrals: CentralSummary[]; grants: CentralGrant[] }

function Permissions({ grants, onRemove }: { grants: CentralGrant[]; onRemove: (g: CentralGrant) => void }) {
  const onError = useCallback((message: string) => showToast(message, 'error'), []);
  const { value: every, save } = useMacSetting(EVERY_SESSION, onError);
  return (
    <>
      {every && (
        <ListSection
          header="Other sessions"
          footer={every.allowWithoutAsking
            ? 'Sessions can create, message, rename, close and kill any session on your Mac, and delete notes and history. Cloud actions still ask.'
            : 'You still allow each prompt, task and new session. Give them a wider reach on your Mac.'}
        >
          <ListRow
            title="Give every session AASC tools"
            subtitle="From the next session you start"
            toggle={{ checked: every.enabled, onChange: (enabled) => void save({ enabled }) }}
          />
          {every.enabled && every.reach && !every.allowWithoutAsking && (
            <ChoiceRow title="Each one reaches" choices={REACHES.slice(0, REACHES.findIndex((r) => r.value === every.reach) + 1)} value={every.reach} onChoose={(reach) => void save({ reach })} />
          )}
          {every.allowWithoutAsking === true && (
            <ListRow title="Allow without asking" subtitle="Only your Mac can turn it back on" toggle={{ checked: true, onChange: () => void save({ allowWithoutAsking: false }) }} />
          )}
          {every.allowWithoutAsking === false && <ListRow title="Allow without asking" subtitle="Turn this on at your Mac" value="Off" />}
        </ListSection>
      )}
      {grants.length > 0 && (
        <ListSection header="Always allowed" footer="Remove one and that central asks again.">
          {grants.map((g) => {
            const who = g.centralName ?? 'A central';
            return (
              <ListRow
                key={`${g.centralId}:${g.tool}`}
                title={g.tool}
                subtitle={who}
                trailing={<Button small className={styles.outline} aria-label={`Remove ${g.tool} for ${who}`} onClick={() => onRemove(g)}>Remove</Button>}
              />
            );
          })}
        </ListSection>
      )}
    </>
  );
}

/** Which agent runs it. Agenda runs Claude only, so it starts without asking. */
function StartSheet({ seat, another, onStarted, onClose }: {
  seat: BuiltinSeatId; another: boolean; onStarted: () => void; onClose: () => void;
}) {
  const [busy, setBusy] = useState<CentralCli | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = async (cli: CentralCli) => {
    if (busy) return;
    setBusy(cli);
    setError(null);
    try {
      await startCentral(seat, cli, another);
      onStarted();
    } catch (e) {
      setError(errorText(e));
      setBusy(null);
    }
  };
  const title = SEATS.find((s) => s.seat === seat)?.title ?? '';
  return (
    <Sheet open onClose={onClose} title={another ? 'Start another Global' : `Start ${title}`} detents={FIT}>
      {error && <p className={styles.problem} role="alert">{error}</p>}
      <ListSection header="Agent" footer={seat === 'agenda' ? undefined : 'Every phone paired with your Mac can use it, and it can read sessions you haven’t shared.'}>
        {CLIS.filter((c) => seat !== 'agenda' || c.cli === 'claude').map((c) => (
          <ListRow
            key={c.cli} title={c.label} value={busy === c.cli ? 'Starting…' : undefined}
            disabledReason={busy && busy !== c.cli ? 'Another is starting.' : undefined} onClick={() => void start(c.cli)}
          />
        ))}
      </ListSection>
    </Sheet>
  );
}

function RunningRow({ central, onStop }: { central: CentralSummary; onStop: () => void }) {
  const push = usePhoneNavStore((s) => s.push);
  const shared = useSessionStore((s) => central.sessionId !== null && s.sessions.has(central.sessionId));
  const name = nameOf(central);
  const open = shared && central.sessionId ? () => push(sessionPath(central.sessionId!)) : undefined;
  return (
    <ListRow
      title={name}
      subtitle={shared ? cliLabel(central.cli) : `${cliLabel(central.cli)} · not shared with your phones`}
      trailing={(
        <>
          {open && <Button small className={styles.outline} aria-label={`Open ${name}`} onClick={open}>Open</Button>}
          {central.sessionId && <Button small className={styles.outline} aria-label={`Stop ${name}`} onClick={onStop}>Stop</Button>}
        </>
      )}
    />
  );
}

function CentralsList({ lists, reload }: { lists: Lists; reload: () => void }) {
  const [starting, setStarting] = useState<{ seat: BuiltinSeatId; another: boolean } | null>(null);
  const [stopping, setStopping] = useState<CentralSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const { centrals, grants } = lists;
  const free = SEATS.filter((s) => !centrals.some((c) => c.builtin === s.seat));
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { showToast(errorText(e), 'error'); }
    setBusy(false);
    setStopping(null);
    reload();
  };
  return (
    <>
      {centrals.length > 0 && (
        <ListSection header="Running">
          {centrals.map((c) => <RunningRow key={c.centralId} central={c} onStop={() => setStopping(c)} />)}
        </ListSection>
      )}
      <ListSection header="Start">
        {free.map((s) => <ListRow key={s.seat} title={s.title} subtitle={s.does} chevron onClick={() => setStarting({ seat: s.seat, another: false })} />)}
        {!free.some((s) => s.seat === 'global') && (
          <ListRow title="Another Global" subtitle={SEATS[0].does} chevron onClick={() => setStarting({ seat: 'global', another: true })} />
        )}
      </ListSection>
      <Permissions grants={grants} onRemove={(g) => void act(() => removeGrant(g))} />
      {starting && <StartSheet {...starting} onStarted={() => { setStarting(null); reload(); }} onClose={() => setStarting(null)} />}
      <ConfirmSheet
        open={stopping !== null}
        title={stopping ? `Stop ${nameOf(stopping)}?` : ''}
        message="Its agent ends now. Work it handed to other sessions goes on."
        confirmLabel="Stop"
        danger
        busy={busy}
        onConfirm={() => { if (stopping?.sessionId) void act(() => stopCentral(stopping.sessionId!)); }}
        onCancel={() => setStopping(null)}
      />
    </>
  );
}

function Centrals() {
  const onError = useCallback((message: string) => showToast(message, 'error'), []);
  const { value: on, failed, save } = useMacSetting(CENTRALS_ON, onError);
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    Promise.all([readCentrals(), readGrants()]).then(([centrals, grants]) => { setLists({ centrals, grants }); setError(null); }, (e: unknown) => setError(errorText(e)));
  }, []);
  // A central's card comes, goes or gets its real id a moment after it starts: read the list again then.
  const cards = useSessionStore((s) => [...s.sessions.values()].filter((x) => x.central && x.status !== 'ended').map((x) => x.sessionId).sort().join(' '));
  const running = on?.enabled === true;
  useEffect(() => { if (running) reload(); }, [running, cards, reload]);
  if (!on) return failed ? <EmptyState title="Couldn’t read the central sessions" message="Check the connection to your Mac, then open this page again." /> : <EmptyState live title="Loading…" />;
  return (
    <>
      <ListSection label="Central sessions" footer={on.enabled === on.nextStart ? undefined : `Restart AASC on your Mac to turn them ${on.nextStart ? 'on' : 'off'}.`}>
        <ListRow title="Central sessions" toggle={{ checked: on.nextStart, onChange: (enabled) => void save({ nextStart: enabled }, { enabled }) }} />
      </ListSection>
      {running && error && <EmptyState title="Couldn’t read the central sessions" message={error} action={<Button onClick={reload}>Try again</Button>} />}
      {running && !error && (lists ? <CentralsList lists={lists} reload={reload} /> : <EmptyState live title="Loading…" />)}
    </>
  );
}

export default function CentralsScreen() {
  const pop = usePhoneNavStore((s) => s.pop);
  return (
    <Screen title="Central sessions" onBack={pop} backLabel="Back to More" testId="phone-centrals">
      <FullControlGate><Centrals /></FullControlGate>
    </Screen>
  );
}
