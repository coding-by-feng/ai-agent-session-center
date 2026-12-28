/**
 * CloudTeams — the Cloud account dialog's "Teams" card (Dec 19 2026, device-parity plan Part E). Full only.
 *
 *   ┌ Teams ──────────────────────────────────────────────┐
 *   │ Studio · invited by bo@…                     [Join] │   invitations to this account
 *   │ Studio        owner · 3 people · 2 computers [Open] │   the account's teams
 *   │ [ New team name            ] [Create]               │
 *   └─────────────────────────────────────────────────────┘
 *
 * Open shows one team (TeamDetail): its people, whether THIS computer is shared with it, and what the team may reach
 * here. The cloud only knows who is in a team; what they reach is this computer's grants, which never leave it.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Button from '@/components/ui/Button';
import TextInput from '@/components/ui/TextInput';
import { TeamsApiError, teamsApi, type TeamsOverview } from '@/lib/teamsApi';
import { useCloudSession } from './cloudSession';
import TeamDetail from './TeamDetail';
import styles from '@/styles/modules/CloudResources.module.css';

const errorText = (error: unknown): string => (error instanceof TeamsApiError ? error.message : 'That didn’t work. Try again.');

/** `titled`: the User Center's Teams page already carries the heading. */
export default function CloudTeams({ titled = true }: { titled?: boolean }) {
  const session = useCloudSession();
  const signedIn = session.status.connection !== null && session.status.state !== 'revoked';
  const [overview, setOverview] = useState<TeamsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    teamsApi.overview()
      .then((o) => { setOverview(o); setError(null); setUnsupported(false); })
      .catch((e: unknown) => {
        if (e instanceof TeamsApiError && e.code === 'unsupported') setUnsupported(true);
        else setError(errorText(e));
      });
  }, []);

  useEffect(() => {
    if (signedIn) refresh();
  }, [signedIn, refresh]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      setError(null);
      refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    void act(async () => {
      const team = await teamsApi.create(trimmed);
      setName('');
      setOpen(team.id);
    });
  };

  if (!signedIn) {
    return (
      <section className={styles.card} aria-labelledby="teams-title">
        <h3 id="teams-title">Teams</h3>
        <p>Sign in above to share this computer with a team.</p>
      </section>
    );
  }
  if (unsupported) return null;

  const opened = open && overview?.groups.find((g) => g.id === open);
  return (
    <section className={styles.card} aria-label="Teams">
      {titled && <h3>Teams</h3>}
      {error && <div className={styles.error} role="alert">{error}</div>}
      {opened ? (
        <TeamDetail
          teamId={opened.id}
          onBack={() => { setOpen(null); refresh(); }}
          onGone={() => { setOpen(null); refresh(); }}
        />
      ) : (
        <>
          {overview && overview.invites.length > 0 && (
            <ul className={styles.teamList} aria-label="Invitations">
              {overview.invites.map((invite) => (
                <li key={invite.inviteId} className={styles.teamRow}>
                  <span className={styles.teamName}>
                    {invite.groupName}
                    <span className={styles.hint}>{invite.invitedBy ? ` · invited by ${invite.invitedBy}` : ' · invitation'}</span>
                  </span>
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => teamsApi.accept(invite.inviteId))}>
                    Join
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {overview && overview.groups.length > 0 && (
            <ul className={styles.teamList} aria-label="Your teams">
              {overview.groups.map((team) => (
                <li key={team.id} className={styles.teamRow}>
                  <span className={styles.teamName}>
                    {team.name}
                    <span className={styles.hint}>
                      {` · ${team.role} · ${team.memberCount} ${team.memberCount === 1 ? 'person' : 'people'} · ${team.machineCount} ${team.machineCount === 1 ? 'computer' : 'computers'}`}
                    </span>
                  </span>
                  <Button size="sm" onClick={() => setOpen(team.id)}>Open</Button>
                </li>
              ))}
            </ul>
          )}
          {overview && overview.groups.length === 0 && overview.invites.length === 0 && (
            <p className={styles.hint}>A team shares chosen sessions on this computer with people you invite.</p>
          )}
          <form className={styles.toolbar} onSubmit={create}>
            <TextInput
              aria-label="New team name"
              placeholder="New team name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" disabled={busy || !name.trim()}>Create</Button>
          </form>
        </>
      )}
    </section>
  );
}
