/**
 * TeamsScreen — More → Teams (Dec 24 2026): the Mac's account's teams. Create one, join one you were invited to, see
 * who is in it, leave it. Needs Full control. Inviting people, their roles and what a team may reach on the Mac stay
 * on the Mac (server/mobile/phoneFullResources.ts).
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, ConfirmSheet, EmptyState, ListRow, ListSection, Screen, Sheet } from '../kit';
import { FullControlGate } from '../FullControlCard';
import { NameForm } from '../project/FileActions';
import { TeamsApiError, teamsApi, type TeamDetail, type TeamsOverview, type TeamSummary } from '@/lib/teamsApi';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import styles from '@/styles/modules/mobile/AccountsPage.module.css';

const FIT = ['fit'] as const;
const LARGE = ['large'] as const;
const errorText = (err: unknown): string => (err instanceof TeamsApiError ? err.message : 'That didn’t work. Try again.');
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const teamLine = (t: TeamSummary): string =>
  `${t.role} · ${plural(t.memberCount, 'person', 'people')} · ${plural(t.machineCount, 'computer', 'computers')}`;

function TeamSheet({ team, onClose, onLeft }: { team: TeamSummary; onClose: () => void; onLeft: () => void }) {
  const [detail, setDetail] = useState<TeamDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    teamsApi.get(team.id).then((d) => { if (live) setDetail(d); }, (e: unknown) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [team.id]);
  const leave = async () => {
    setBusy(true);
    try {
      await teamsApi.leave(team.id);
      onLeft();
    } catch (e) {
      setError(errorText(e));
      setAsking(false);
      setBusy(false);
    }
  };
  if (asking) {
    return (
      <ConfirmSheet
        open
        title={`Leave ${team.name}?`}
        message="Its people no longer reach your Mac, and your Mac no longer reaches theirs."
        confirmLabel="Leave"
        danger
        busy={busy}
        onConfirm={() => void leave()}
        onCancel={() => setAsking(false)}
      />
    );
  }
  return (
    <Sheet open onClose={onClose} title={team.name} detents={LARGE}>
      {error && <p className={styles.problem} role="alert">{error}</p>}
      {!detail && !error && <EmptyState live title="Loading…" />}
      {detail && (
        <>
          <ListSection header="People">
            {detail.members.map((m) => <ListRow key={m.ownerId} title={m.email ?? 'A member'} value={m.role} />)}
          </ListSection>
          {detail.machines.length > 0 && (
            <ListSection header="Computers">
              {detail.machines.map((m) => <ListRow key={m.deviceId} title={m.name} subtitle={m.mine ? undefined : m.ownerEmail ?? undefined} />)}
            </ListSection>
          )}
          {detail.role === 'owner'
            ? <p className={styles.note}>You own this team. Invite people, share your Mac with it or delete it on the Mac.</p>
            : (
              <ListSection label="Leave" footer="Share your Mac with this team on the Mac.">
                <ListRow title="Leave team" destructive onClick={() => setAsking(true)} />
              </ListSection>
            )}
        </>
      )}
    </Sheet>
  );
}

function Teams() {
  const [overview, setOverview] = useState<TeamsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<TeamSummary | null>(null);
  const load = useCallback(() => {
    teamsApi.overview().then((o) => { setOverview(o); setError(null); }, (e: unknown) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setCreating(false);
      load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (!overview) {
    return error
      ? <EmptyState title="Couldn’t load your teams" message={error} action={<Button onClick={load}>Try again</Button>} />
      : <EmptyState live title="Loading…" />;
  }
  return (
    <>
      {error && !creating && <p className={styles.problem} role="alert">{error}</p>}
      {overview.invites.length > 0 && (
        <ListSection header="Invitations">
          {overview.invites.map((i) => (
            <ListRow
              key={i.inviteId}
              title={i.groupName}
              subtitle={i.invitedBy ? `Invited by ${i.invitedBy}` : undefined}
              trailing={<Button small className={styles.outline} loading={busy} aria-label={`Join ${i.groupName}`} onClick={() => void act(() => teamsApi.accept(i.inviteId))}>Join</Button>}
            />
          ))}
        </ListSection>
      )}
      <ListSection header="Your teams">
        {overview.groups.map((t) => <ListRow key={t.id} title={t.name} subtitle={teamLine(t)} chevron onClick={() => setOpen(t)} />)}
        <ListRow title="New team…" onClick={() => { setError(null); setCreating(true); }} />
      </ListSection>
      <Sheet open={creating} onClose={() => setCreating(false)} title="New team" detents={FIT}>
        <NameForm label="Team name" submit="Create" busy={busy} error={error} onSubmit={(name) => void act(() => teamsApi.create(name))} />
      </Sheet>
      {open && <TeamSheet team={open} onClose={() => setOpen(null)} onLeft={() => { setOpen(null); load(); }} />}
    </>
  );
}

export default function TeamsScreen() {
  const pop = usePhoneNavStore((s) => s.pop);
  return (
    <Screen title="Teams" onBack={pop} backLabel="Back to More" testId="phone-teams">
      <FullControlGate><Teams /></FullControlGate>
    </Screen>
  );
}
