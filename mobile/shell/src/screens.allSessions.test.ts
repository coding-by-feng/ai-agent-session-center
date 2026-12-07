// @vitest-environment jsdom
// Dec 4 2026: the list of computers also lists each computer's sessions, so a session on another computer opens in
// one tap (allSessions.ts). Each computer is signed in to with its own key and lists only what it shares with this
// phone; one that doesn't answer never holds up the others.
import { afterEach, describe, expect, it } from 'vitest';
import { listableMacs, loadMacSessions, loadMacSessionsFully, refusalKey, sessionsForList, withinListTime } from './allSessions';
import type { SessionLite } from './sessions';
import { LAST_MAC_KEY, loadUnknownTwins, saveUnknownTwins, writeMacCredentials } from './savedMacs';
import { click, createHarness, KASON_MBP, seedMac, STUDIO, TAILNET, until } from './testing/shellHarness';

afterEach(() => {
  document.body.replaceChildren();
});

const rowOf = (root: HTMLElement, name: string): HTMLElement | null =>
  Array.from(root.querySelectorAll<HTMLElement>('.mac')).find((r) => r.querySelector('.mac-name')?.textContent === name) ?? null;
const sessionTitles = (row: HTMLElement | null): string[] =>
  Array.from(row?.querySelectorAll('.mac-session-title') ?? []).map((n) => n.textContent ?? '');

const SESSIONS = [
  { sessionId: 'radar', status: 'working', title: 'Radar News', lastActivityAt: 300 },
  { sessionId: 'blog', status: 'approval', title: 'Blog Create', lastActivityAt: 100 },
  { sessionId: 'old', status: 'ended', title: 'Old one', lastActivityAt: 900 },
  { sessionId: 'docs', status: 'idle', title: 'Docs', lastActivityAt: 200 },
];

/** Kason-MBP answers on Tailscale and shares SESSIONS; Studio answers nowhere. */
async function twoComputers(sessions = SESSIONS) {
  const t = createHarness({ search: '?tap=1&switch=1', store: { [LAST_MAC_KEY]: KASON_MBP.id }, mac: { reachable: [TAILNET], sessions } });
  await seedMac(t, KASON_MBP);
  await seedMac(t, STUDIO);
  await t.app.start();
  return t;
}

describe('every computer’s sessions on the list', () => {
  it('lists a computer’s shared sessions under its row: waiting on you first, ended ones left out', async () => {
    const t = await twoComputers();
    await until(t.root, () => sessionTitles(rowOf(t.root, 'Kason-MBP')).length > 0);
    expect(sessionTitles(rowOf(t.root, 'Kason-MBP'))).toEqual(['Blog Create', 'Radar News', 'Docs']);
    expect(rowOf(t.root, 'Kason-MBP')?.querySelector('[data-session="blog"]')?.textContent).toContain('Needs approval');
    expect(t.navigations).toEqual([]); // listing opens nothing
  });

  it('opens a session on its computer in one tap, straight to its Chat', async () => {
    const t = await twoComputers();
    await until(t.root, () => sessionTitles(rowOf(t.root, 'Kason-MBP')).length > 0);
    click(t.root, /^Radar News, Working, on Kason-MBP/);
    await until(t.root, () => t.navigations.length > 0);
    expect(t.navigations).toEqual([`${TAILNET}/?session=radar&tab=conversation`]);
  });

  it('shows nothing for a computer that doesn’t answer, and it doesn’t hold up the others', async () => {
    const t = await twoComputers();
    await until(t.root, () => sessionTitles(rowOf(t.root, 'Kason-MBP')).length > 0);
    await until(t.root, () => !rowOf(t.root, 'Studio')?.querySelector('.mac-sessions-note'), 10_000);
    expect(rowOf(t.root, 'Studio')?.querySelector('.mac-sessions')).toBeNull();
  });

  it('lists a computer again once its key signs in where a refusal had been saved for it', async () => {
    const t = createHarness({ search: '?tap=1', mac: { reachable: [TAILNET], sessions: SESSIONS } });
    await seedMac(t, KASON_MBP);
    await saveUnknownTwins(t.deps.store, [refusalKey(KASON_MBP.id, TAILNET)]); // e.g. another Mac held the address once
    await t.app.start();
    expect(rowOf(t.root, 'Kason-MBP')?.querySelector('.mac-sessions')).toBeNull(); // not proved there in the background
    click(t.root, /^Kason-MBP/);
    await until(t.root, () => t.navigations.length > 0);
    expect(await loadUnknownTwins(t.deps.store)).toEqual([]);
  });

  it('says so when a computer shares no sessions with this device', async () => {
    const t = await twoComputers([]);
    await until(t.root, () => (rowOf(t.root, 'Kason-MBP')?.textContent ?? '').includes('No sessions shared'));
  });
});

describe('sessionsForList / loadMacSessions', () => {
  const s = (id: string, status: SessionLite['status'], at: number): SessionLite =>
    ({ sessionId: id, status, title: id, lastActivityAt: at, startedAt: 0, muted: false, hasInterruption: false });

  it('puts approval and input first, then the most recently active, without ended', () => {
    const out = sessionsForList([s('a', 'idle', 5), s('b', 'input', 1), s('c', 'ended', 9), s('d', 'working', 7), s('e', 'approval', 2)]);
    expect(out.map((x) => x.sessionId)).toEqual(['e', 'b', 'd', 'a']);
  });

  it('signs in in the background only where no login-limit strike can be spent for nothing', () => {
    const office = { ...KASON_MBP, id: '6f1c2a10-0000-4000-8000-000000000004', name: 'Office-Mac' }; // same addresses
    const ids = (lastId: string | null, refused: string[] = []) => listableMacs([KASON_MBP, office, STUDIO], lastId, refused).map((m) => m.name);
    expect(ids(null)).toEqual(['Studio']); // two rows on one address: neither, until one was used last
    expect(ids(KASON_MBP.id)).toEqual(['Kason-MBP', 'Studio']);
    expect(ids(null, [refusalKey(STUDIO.id, 'http://100.88.1.7:3333')])).toEqual([]); // refused at its only address
    expect(listableMacs([{ ...STUDIO, status: 'pending' }], null, []).length).toBe(0);
  });

  it('reports a refusal even when it comes after the list stopped waiting (never a strike spent unrecorded)', async () => {
    const t = createHarness({ mac: { reachable: [TAILNET] } });
    await writeMacCredentials(t.deps.vault, KASON_MBP.id, { deviceId: crypto.randomUUID(), deviceToken: 'f'.repeat(64) }); // a key this Mac doesn't know
    // The sign-in's answer comes after the list stopped waiting (a slow path).
    const slow = { ...t.deps, http: { ...t.deps.http, post: async (url: string, body: unknown) => {
      if (url.endsWith('/api/mobile/session')) await new Promise((r) => setTimeout(r, 50));
      return t.deps.http.post(url, body);
    } } } as typeof t.deps;
    const refusedAt: string[] = [];
    const full = loadMacSessionsFully(slow, KASON_MBP, [], (o) => refusedAt.push(o));
    await expect(withinListTime(full, 10)).resolves.toEqual({ state: 'offline' }); // the list stopped waiting
    expect(refusedAt).toEqual([]);
    await expect(full).resolves.toMatchObject({ state: 'unavailable', reason: 'signed-out', refusedAt: TAILNET });
    expect(refusedAt).toEqual([TAILNET]);
    expect(t.mac.strikes()).toBe(1);
  });

  it('says Offline once its time is up, never waiting on a computer that hangs', async () => {
    const hang = new Promise<never>(() => undefined);
    const deps = {
      requester: { request: () => hang },
      http: { get: () => hang, post: () => hang },
      vault: { get: () => hang, set: () => hang, remove: () => hang },
    } as unknown as Parameters<typeof loadMacSessions>[0];
    await expect(loadMacSessions(deps, KASON_MBP, [], 20)).resolves.toEqual({ state: 'offline' });
  });
});
