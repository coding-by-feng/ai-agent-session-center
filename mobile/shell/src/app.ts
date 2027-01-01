// app.ts — the shell's screens wired to its flows (AASC-17).
//
// One screen at a time, drawn from a `Screen` value. Every change of screen
// bumps `gen`, so an answer that arrives for a screen the user already left is
// dropped. Work that writes the saved list runs one at a time (`serial`), so an
// approval check and an unpair can't overwrite each other's list.
//
// Never acts on a link without a tap: a scanned, pasted, typed or opened link
// only ever leads to "Pair with <Mac>?".
import { computerEntries, requestedComputer, withComputerList } from './computerList.js';
import { preloadComputers } from './preloadViews.js';
import { isAuthCallback } from './accountSignIn.js';
import { createAccountWiring } from './accountWiring.js';
import type { Candidate } from './connectionPlan.js';
import { createExtras } from './extras.js';
import { defaultDeviceName, deviceNoun } from './formFactor.js';
import { resumeAway } from './lockGate.js';
import { manualLink } from './manualEntry.js';
import type { ShellDeps } from './native.js';
import { pairingLinkRefusal, readPairingLink, type PairingLink } from './pairingLink.js';
import { parseReauthRequest } from './reauth.js';
import { parseCallRequest } from './voiceCall.js';
import { browserAudioEnv } from './voiceAudio.js';
import { createCallWiring, openCallLine } from './callWiring.js';
import { allowedOrigins, allowedPins, LAST_MAC_KEY, loadMacs, loadUnknownTwins, saveMacs, saveUnknownTwins, withMac, type SavedMac } from './savedMacs.js';
import { pairNewMac, probeWith, SESSION_COOKIE_MAX_AGE, signInAndOpen, unpairMac, type OpenOutcome } from './shellFlows.js';
import { TLS_REQUIRED_TEXT } from './pairingClient.js';
import { reachOne, reachTargets, type Reach } from './macReach.js';
import { listableMacs, loadMacSessions, loadMacSessionsFully, needsYou, refusalKey, withinListTime, type MacSessions } from './allSessions.js';
import { deepLinkPath } from './notificationTap.js';
import { cleanLabel } from './text.js';
import { renderAccountDelete, renderAccountMatch } from './ui/accountScreens.js';
import { renderMacs, renderSettings } from './ui/macScreens.js';
import { renderLocked, renderPhone, renderShare } from './ui/extraScreens.js';
import { renderConfirm, renderNeedsApp, renderPair } from './ui/pairScreens.js';
import { PATH_LABEL } from './ui/parts.js';
import type { Actions, Screen, ScreenContext, UnpairStep } from './ui/screen.js';
import { renderApprove, renderConnecting, renderLanOffer, renderOffline } from './ui/statusScreens.js';
import { renderCall } from './ui/callScreen.js';
import { applyScroll, readScroll } from './ui/keepScroll.js';
import { lanOfferDue, markLanOffered } from './lanOffer.js';
import { withVaultCopy } from './vaultCopy.js';

/** How often the approval screen asks the Mac. */

/** How often the pages' chips get fresh needs-you counts while a page is in front (Dec 19 2026). */
export const COUNTS_MS = 60_000;
export const APPROVAL_POLL_MS = 3_000;
/** Past the Mac's 10-minute pending expiry (deviceAuth PENDING_TTL_MS): it has answered by then. */
export const APPROVAL_POLL_MAX_MS = 11 * 60_000;
/** AASC's default port, prefilled in the typed-code form (the Mac's code screen doesn't show it). */
const DEFAULT_PORT = '3333';
/** What the phone says when a saved Mac's sign-in came back 401 (OpenOutcome `revoked`). */
const REVOKED_TEXT: Record<Extract<OpenOutcome, { kind: 'revoked' }>['why'], (mac: string) => string> = {
  revoked: (mac) => `${mac} removed this phone. Pair again to use it.`,
  'key-missing': (mac) => `This phone lost its key for ${mac}. Pair again to use it.`,
  unfinished: (mac) => `${mac} didn’t finish connecting. Tap Connect to try again.`,
};

/**
 * Preferences key: a hash of the launch link already handled. The app keeps
 * its launch link for the activity's lifetime, so without this every return to
 * the shell would ask "Pair with …?" again for a code that's spent. A hash: the
 * link carries one-time codes, which don't belong in Preferences.
 */
export const HANDLED_LAUNCH_KEY = 'aasc.handledLaunch';

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const BAD_LINK_MESSAGE = 'That isn’t an AASC pairing link. It starts with https://aasc.work/pair#';

export interface ShellApp {
  start(): Promise<void>;
  dispose(): void;
  /** The screen on show (tests, and the native layer's back button later). */
  current(): Screen;
}

/**
 * The native resume path (AASC-21 lock): `?resume=1&away=…&back=/path` from a Mac's page. Its `back`
 * goes through the same rule as a re-auth's (a path on the paired Mac, nothing else).
 */
function resumeBack(search: string): { back: string } | null {
  const p = new URLSearchParams(search);
  if (p.get('resume') !== '1') return null;
  return parseReauthRequest(`?reauth=1&back=${encodeURIComponent(p.get('back') ?? '/')}`);
}

function pairScreen(notice: string | null = null, error: string | null = null): Screen {
  return { name: 'pair', notice, error, linkText: '', address: '', port: DEFAULT_PORT, code: '', manualOpen: false, manualError: null };
}

export interface ShellTiming {
  pollMs: number;
  pollMaxMs: number;
  /** How long opening a Mac waits for its backend device (shellFlows LINK_BUDGET_MS). */
  linkMs?: number;
  /** How long opening a Mac spends retiring older rows for it (shellFlows RETIRE_BUDGET_MS). */
  retireMs?: number;
  /** How long the account directory's address hints may take (accountMacs DIRECTORY_HINTS_MS). */
  hintsMs?: number;
}

export function createShellApp(
  root: HTMLElement, givenDeps: ShellDeps | null, timing: ShellTiming = { pollMs: APPROVAL_POLL_MS, pollMaxMs: APPROVAL_POLL_MAX_MS },
): ShellApp {
  // The saved Macs survive an app delete through their copy in the vault (vaultCopy.ts, Nov 17 2026).
  const deps: ShellDeps | null = givenDeps ? { ...givenDeps, store: withVaultCopy(givenDeps.store, givenDeps.vault) } : null;
  let screen: Screen = pairScreen();
  let macs: SavedMac[] = [];
  let gen = 0;
  /** The Mac being unpaired from the list or its settings; one at a time. */
  let unpairing: string | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let offLink: (() => void) | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  /** The opening the home-network offer holds back ("Not now" goes on with it). */
  let offeredLeave: Extract<OpenOutcome, { kind: 'navigate' }> | null = null;
  /** Nov 27 2026: opened as the switcher (`?tap=1&switch=1`) from this computer's page (the one used last). */
  let switchFrom: string | null = null;
  /** Which rows of the list answered (macReach.ts), probed once each time the list opens. */
  let reach: ReadonlyMap<string, Reach> = new Map();
  let reachStarted = new Set<string>();
  let reachRound = 0;
  /** Dec 4 2026: each computer's sessions on the list, loaded once each time the list opens (allSessions.ts). */
  let macSessions: ReadonlyMap<string, MacSessions> = new Map();
  let sessionsStarted = new Set<string>();
  /** Computers that didn't know this phone's key this run: not signed in to again in the background (each failed
   *  proof costs that Mac a login-limit strike); opening one sorts it out. */
  const sessionsRefused = new Set<string>();
  /** Each computer's listing still running, kept across openings: a reopened list waits on it, never signs in twice. */
  const sessionsInFlight = new Map<string, Promise<MacSessions>>();
  /** Dec 16 2026: a computer's view is in front of this page (ComputerViews); any screen this page shows hides it. */
  let viewShown = false;
  /** The other computers' pages are loaded once per run of this page, after the first one opens. */
  let preloadStarted = false;
  /** Dec 19 2026: computers that were off when their pages were loaded; tried again when the phone is back online. */
  let preloadOffline = new Set<string>();
  let preloadOpenId: string | null = null;
  /** Dec 19 2026: each computer's needs-you count as last read, for the pages' devices switcher chips. */
  let needsYouCounts = new Map<string, number>();
  let countsTimer: ReturnType<typeof setInterval> | null = null;
  let countsRunning = false;

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const find = (id: string) => macs.find((m) => m.id === id);
  // Plan 17: signed in to AASC Cloud, the list is home even with nothing saved yet (it shows the account's Macs).
  const homeScreen = (notice: string | null = null): Screen => (macs.length || account?.signedIn()
    ? { name: 'macs', notice, ...(switchFrom ? { switchFrom } : {}) }
    : pairScreen(notice));
  const defaultPhoneName = () => defaultDeviceName(deps?.os ?? 'web', deps?.formFactor);

  // AASC-19 / AASC-21: share, lock, push, this phone's settings.
  const extras = deps
    ? createExtras({
        deps,
        macs: () => macs,
        setMacs: (next) => {
          macs = next;
        },
        screen: () => screen,
        show,
        update,
        gen: () => gen,
        home: homeScreen,
        pair: (notice) => pairScreen(notice),
        serial,
        guard,
      })
    : null;
  // Plan 17: AASC Cloud sign-in and the account's Macs.
  const account = deps
    ? createAccountWiring({
        deps,
        macs: () => macs,
        setMacs: (next) => {
          macs = next;
        },
        screen: () => screen,
        show,
        update,
        redraw: () => render(false),
        gen: () => gen,
        home: homeScreen,
        pair: (notice, accountError = null) => ({ ...pairScreen(notice), accountError }),
        serial,
        guard,
        phoneName: () => defaultPhoneName(),
        open: (mac) => connect(mac, '/', false),
        tryingText,
        hintsMs: timing.hintsMs,
      })
    : null;
  // Nov 15 2026: a voice call to AASC, asked for by the Mac's page (`?call=1`).
  const call = deps
    ? createCallWiring({
        requester: deps.requester,
        openLine: (mac) => serial(() => openCallLine(deps, macs, mac)),
        macs: () => macs,
        setMacs: (next) => {
          macs = next;
        },
        screen: () => screen,
        show,
        update,
        backToMac: (mac, back) => void connect(mac, back, false),
        // Dec 20 2026: the app's native socket where it has one (a secure page can't open ws:// to a LAN Mac).
        rtcEnv: () => browserAudioEnv(deps.callSocket),
        now: Date.now,
        layer: deps.callLayer ?? null,
        audio: deps.callAudio ?? null,
        nativeAudio: deps.nativeCallAudio ?? null,
        setCookie: (origin, token) => deps.cookies.set(origin, token, SESSION_COOKIE_MAX_AGE),
      })
    : null;
  const noop = () => undefined;
  const extrasActions = () => extras?.actions ?? {
    shareTo: noop, shareSession: noop, finishShare: noop, unlock: noop, showPhone: noop, setLockEnabled: noop, setRelockMinutes: noop,
  };

  function stopPoll(): void {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function show(next: Screen): void {
    gen += 1;
    stopPoll();
    // A screen of the app's own (the lock, a sign-in, a call, a share) shows over any computer's view.
    if (viewShown) {
      viewShown = false;
      void deps?.views?.hideAll().catch(() => undefined);
    }
    if (next.name === 'macs' && screen.name !== 'macs') {
      // The list opened (again): every row is asked afresh; answers from an earlier opening are dropped.
      reachRound += 1;
      reach = new Map();
      reachStarted = new Set();
      macSessions = new Map();
      sessionsStarted = new Set();
    }
    screen = withoutStaleUnpair(account?.settle(next) ?? next);
    render(true);
  }

  /**
   * Nov 27 2026: ask each row of the list not asked yet this opening whether it answers (the account's rows come
   * later, once AASC Cloud lists them). Each answer draws the list again; nothing waits for it.
   */
  function startReach(): void {
    if (!deps || screen.name !== 'macs') return;
    const probe = probeWith(deps);
    const round = reachRound;
    for (const target of reachTargets(macs, account?.view()?.macs ?? [])) {
      if (reachStarted.has(target.key)) continue;
      reachStarted.add(target.key);
      void reachOne(probe, target).then((answer) => {
        if (round !== reachRound) return;
        reach = new Map(reach).set(target.key, answer);
        if (screen.name === 'macs') render(false);
      });
    }
  }

  /**
   * Dec 4 2026: list each paired computer's sessions under its row, so a session on another computer opens in one
   * tap. Each computer is asked on its own and draws the list again when it answers; nothing waits for it.
   */
  function startSessions(): void {
    if (!deps || screen.name !== 'macs' || sessionsStarted.has('*')) return;
    const d = deps;
    const round = reachRound;
    sessionsStarted.add('*'); // one pass per opening; the pass reads the store first
    void (async () => {
      const [lastId, refused] = await Promise.all([
        d.store.get(LAST_MAC_KEY).catch(() => null),
        loadUnknownTwins(d.store).catch(() => [] as string[]),
      ]);
      if (round !== reachRound || screen.name !== 'macs') return;
      const targets = listableMacs(macs, lastId, refused).filter((m) => !sessionsStarted.has(m.id) && !sessionsRefused.has(m.id));
      if (targets.length === 0) return;
      for (const mac of targets) {
        sessionsStarted.add(mac.id);
        macSessions = new Map(macSessions).set(mac.id, { state: 'loading' });
        const full = sessionsInFlight.get(mac.id) ?? startListing(d, mac, refused);
        const draw = (answer: MacSessions) => {
          if (round !== reachRound) return;
          macSessions = new Map(macSessions).set(mac.id, answer);
          if (screen.name === 'macs') render(false);
        };
        void withinListTime(full).then((answer) => {
          draw(answer);
          // Cut off as Offline: draw the real answer too when it comes, while this opening lasts.
          if (answer.state === 'offline') void full.then((late) => { if (late.state !== 'offline') draw(late); });
        });
      }
      if (screen.name === 'macs') render(false); // "Loading sessions…" under the rows that just started
    })();
  }

  /**
   * One computer's listing, run to the end whoever is still waiting: a refusal is saved the moment it happens (in
   * the sign-in's own `serial` turn), even after the list stopped waiting or closed, so it is never proved again.
   */
  function startListing(d: ShellDeps, mac: SavedMac, refused: readonly string[]): Promise<MacSessions> {
    const full = loadMacSessionsFully(d, mac, refused, (origin) => {
      sessionsRefused.add(mac.id);
      const key = refusalKey(mac.id, origin);
      void serial(async () => {
        const now = await loadUnknownTwins(d.store).catch(() => [] as string[]);
        if (!now.includes(key)) await saveUnknownTwins(d.store, [...now, key]);
      }).catch(() => undefined);
    }).then((answer) => {
      if (answer.state === 'unavailable' && answer.reason === 'signed-out') sessionsRefused.add(mac.id);
      return answer;
    });
    sessionsInFlight.set(mac.id, full);
    void full.finally(() => {
      if (sessionsInFlight.get(mac.id) === full) sessionsInFlight.delete(mac.id);
    });
    return full;
  }

  /** The lock shows the screen from before it again: an unpair that finished meanwhile no longer says "Telling …". */
  function withoutStaleUnpair(next: Screen): Screen {
    if (next.name === 'macs' && next.unpair?.step === 'busy' && next.unpair.macId !== unpairing) return { ...next, unpair: null };
    if (next.name === 'settings' && next.step === 'busy' && next.macId !== unpairing) return { ...next, step: 'idle' };
    return next;
  }

  function update(patch: Partial<Record<string, unknown>>): void {
    screen = { ...screen, ...patch } as Screen;
    render(false);
  }

  function render(moved: boolean): void {
    const focusedId = root.contains(document.activeElement) ? document.activeElement?.id : '';
    const scroll = readScroll(root.querySelector<HTMLElement>('.call-transcript'));
    root.replaceChildren(draw());
    applyScroll(root.querySelector<HTMLElement>('.call-transcript'), scroll);
    root.dataset.screen = screen.name;
    const again = !moved && focusedId ? root.querySelector<HTMLElement>(`#${focusedId}`) : null;
    (again ?? root.querySelector<HTMLElement>('#screen-title'))?.focus({ preventScroll: !moved });
    startReach();
    startSessions();
  }

  function draw(): HTMLElement {
    const ctx: ScreenContext = {
      macs,
      scannerAvailable: deps?.scanner.available ?? false,
      actions,
      lock: extras?.lockView() ?? null,
      pushNote: extras?.pushNote() ?? '',
      device: deviceNoun(deps?.os ?? 'web', deps?.formFactor),
      account: account?.view() ?? null,
      canSignIn: account?.canSignIn() ?? false,
      reach,
      sessions: macSessions,
    };
    const s = screen;
    switch (s.name) {
      case 'needs-app': return renderNeedsApp();
      case 'share': return renderShare(s, ctx);
      case 'locked': return renderLocked(s, ctx);
      case 'phone': return renderPhone(s, ctx);
      case 'pair': return renderPair(s, ctx);
      case 'confirm': return renderConfirm(s, ctx);
      case 'macs': return renderMacs(s, ctx);
      case 'approve': return renderApprove(s, ctx);
      case 'account-match': return renderAccountMatch(s, ctx);
      case 'account-delete': return renderAccountDelete(ctx);
      default: {
        const mac = find(s.macId);
        if (!mac) return renderMacs({ name: 'macs', notice: null }, ctx);
        if (s.name === 'settings') return renderSettings(s, mac, ctx);
        if (s.name === 'connecting') return renderConnecting(s, mac, ctx);
        if (s.name === 'lan-offer') return renderLanOffer(mac, ctx);
        if (s.name === 'call') return renderCall(s, mac, ctx);
        return renderOffline(s, mac, ctx);
      }
    }
  }

  /** The unpair question's step, on whichever screen asks it: the Mac's settings or its row in Your Macs. */
  function asksAbout(macId: string): boolean {
    return (screen.name === 'macs' && screen.unpair?.macId === macId)
      || (screen.name === 'settings' && screen.macId === macId && screen.step !== 'idle');
  }

  function setUnpairStep(macId: string, step: UnpairStep, clearNotice = false): void {
    const notice = clearNotice ? { notice: null } : {};
    if (screen.name === 'macs') update({ unpair: step === 'idle' ? null : { macId, step }, ...notice });
    else if (screen.name === 'settings' && screen.macId === macId) update({ step, ...notice });
  }

  /** Any unexpected failure lands on a calm screen instead of a frozen one. */
  function guard(fn: () => Promise<void>): () => void {
    return () => {
      fn().catch(() => show(homeScreen('Something went wrong. Try again.')));
    };
  }

  function showConfirm(link: PairingLink): void {
    show({ name: 'confirm', link, allowLan: false, phoneName: defaultPhoneName(), busy: null, error: null });
  }

  function tryingText(mac: { name: string; port: number }, c: Candidate): string {
    return `Trying ${PATH_LABEL[c.kind]} (${new URL(c.origin).hostname}:${mac.port})…`;
  }

  // ── Approval ─────────────────────────────────────────────────────────

  function showApprove(mac: SavedMac, checkNow: boolean): void {
    show({ name: 'approve', mac, state: 'waiting', message: null });
    const my = gen;
    const started = Date.now();
    const tick = async (): Promise<void> => {
      pollTimer = null;
      const current = find(mac.id);
      if (my !== gen || !deps || !current) return;
      const out = await openMac(deps, current, '/', my);
      if (my !== gen) return;
      if (out.kind === 'revoked') {
        update({ state: 'refused' });
        return;
      }
      if (out.kind === 'navigate') {
        await extras?.approved(); // the one-time notification question, before the Mac's page loads
        if (my === gen) leaveFor(out);
        return;
      }
      if (Date.now() - started >= timing.pollMaxMs) {
        update({ state: 'stalled', message: null });
        return;
      }
      if (out.kind === 'offline') update({ state: 'unreachable', message: null });
      else if (out.kind === 'error') update({ state: 'error', message: out.message });
      else if (screen.name === 'approve' && screen.state !== 'waiting') update({ state: 'waiting', message: null });
      pollTimer = setTimeout(() => void tick().catch(() => undefined), timing.pollMs);
    };
    pollTimer = setTimeout(() => void tick().catch(() => undefined), checkNow ? 0 : timing.pollMs);
  }

  // ── Opening a Mac ────────────────────────────────────────────────────

  /**
   * signInAndOpen in its serial turn, leaving `macs` as the store has it whatever the screen does next: a sign-in
   * may retire other rows for this Mac or forget this one, and the next turn (a cancel's unpair) reads `macs`.
   * Once the user has moved on (`gen`), no other row is retired.
   */
  function openMac(
    d: ShellDeps, mac: SavedMac, back: string, my: number, onTry?: (c: Candidate) => void, onSearch?: () => void,
  ): Promise<OpenOutcome> {
    return serial(async () => {
      const out = await signInAndOpen(d, macs, mac, back, onTry, {
        linkMs: timing.linkMs, retireMs: timing.retireMs, proceed: () => my === gen, onSearch,
      });
      if (out.kind === 'navigate' && out.retired && my !== gen) void extras?.backendLinked(); // drop the retired rows' push credentials
      if (out.kind === 'navigate' || out.kind === 'revoked' || (out.kind === 'error' && out.macs)) {
        macs = out.macs ?? macs;
        // The user went back meanwhile: what they see must not keep a row this sign-in removed.
        if (my !== gen && screen.name === 'settings' && !find(screen.macId)) show(homeScreen(null));
        else if (my !== gen && screen.name === 'macs') {
          if (macs.length) render(false);
          else show(homeScreen(null));
        }
      }
      return out;
    });
  }

  function leaveFor(out: Extract<OpenOutcome, { kind: 'navigate' }>): void {
    show({ name: 'connecting', macId: out.mac.id, back: '/', reauth: false, status: `Loading ${out.mac.name}…` });
    // Dec 9 2026: the page's devices switcher needs this phone's computers (names only: computerList.ts).
    const url = withComputerList(out.url, out.macs, out.mac.id, needsYouCounts);
    const views = deps?.views;
    if (!views) {
      deps?.navigator.go(url);
      return;
    }
    // Dec 16 2026: the computer's page opens in its own kept-loaded view; this page stays underneath.
    const my = gen;
    void views.open(out.mac.id, url).then(() => {
      if (my !== gen) return;
      viewShown = true;
      startPreload(out.mac.id);
    }, () => {
      if (my === gen) deps?.navigator.go(url); // no view: the page loads here, as before
    });
  }

  /** The other computers' pages, loaded hidden one at a time (preloadViews.ts), once per run of this page. */
  function startPreload(openId: string): void {
    const d = deps;
    if (!d?.views || preloadStarted) return;
    preloadStarted = true;
    preloadOpenId = openId;
    void runPreload(null).then(() => refreshCounts());
    if (d.views.tell && !countsTimer) countsTimer = setInterval(() => void refreshCounts(), COUNTS_MS);
    // Dec 19 2026: a computer that was off is tried again when the network comes back or the app returns to the front.
    if (typeof window !== 'undefined') window.addEventListener('online', retryOfflinePreloads);
    d.lifecycle?.onResume(retryOfflinePreloads);
  }

  /**
   * Dec 19 2026: read how many sessions wait on the user on each computer, then hand every kept page the list again so
   * its chips show the counts. Only while a page is in front and the app is; a computer that didn't answer shows none.
   */
  async function refreshCounts(): Promise<void> {
    const d = deps;
    if (!d?.views?.tell || !viewShown || countsRunning) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    countsRunning = true;
    try {
      const refused = await loadUnknownTwins(d.store).catch(() => [] as string[]);
      const listed = listableMacs(macs, preloadOpenId, refused);
      const answers = await Promise.all(listed.map((m) => loadMacSessions(d, m, refused)));
      const next = new Map<string, number>();
      listed.forEach((m, i) => {
        const a = answers[i];
        if (a.state === 'ok') next.set(m.id, a.sessions.filter(needsYou).length);
      });
      needsYouCounts = next;
      const tell = d.views.tell.bind(d.views);
      await Promise.all(macs.filter((m) => m.status === 'active')
        .map((m) => tell(m.id, JSON.stringify(computerEntries(macs, m.id, next))).catch(() => false)));
    } catch {
      /* the chips keep what they showed */
    } finally {
      countsRunning = false;
    }
  }

  function retryOfflinePreloads(): void {
    if (preloadOffline.size > 0 && viewShown) void runPreload(preloadOffline);
  }

  async function runPreload(only: ReadonlySet<string> | null): Promise<void> {
    const d = deps;
    if (!d?.views || !preloadOpenId) return;
    const views = d.views;
    try {
      const refused = await loadUnknownTwins(d.store).catch(() => [] as string[]);
      const done = await preloadComputers(d, views, macs, preloadOpenId, refused, {
        proceed: () => viewShown,
        only: only ?? undefined,
        onRefused: (key) => void serial(async () => {
          const now = await loadUnknownTwins(d.store).catch(() => [] as string[]);
          if (!now.includes(key)) await saveUnknownTwins(d.store, [...now, key]);
        }).catch(() => undefined),
      });
      const stillOff = new Set([...done].filter(([, outcome]) => outcome === 'offline').map(([id]) => id));
      preloadOffline = only ? new Set([...preloadOffline].filter((id) => !done.has(id) || stillOff.has(id))) : stillOff;
    } catch {
      /* the chips open those computers as before */
    }
  }

  /** Save the home-network choice for `mac` and let the WebView reach its addresses accordingly. */
  async function saveLanAllowed(mac: SavedMac, allowed: boolean): Promise<SavedMac> {
    const next: SavedMac = { ...mac, lanAllowed: allowed, lastPath: !allowed && mac.lastPath === 'lan' ? null : mac.lastPath };
    if (!deps) return next;
    const d = deps;
    await serial(async () => {
      macs = withMac(macs, next);
      await saveMacs(d.store, macs);
      await d.navigator.allowOrigins(allowedOrigins(macs), allowedPins(macs));
    });
    return next;
  }

  async function connect(mac: SavedMac, back: string, reauth: boolean, triedView = false): Promise<void> {
    if (!deps) return;
    if (mac.status === 'pending') {
      showApprove(mac, true);
      return;
    }
    // Dec 19 2026: a row of "Your computers" for a computer whose page is kept loaded brings it to the front as it is.
    if (!reauth && !triedView && back === '/' && deps.views && (await deps.views.show(mac.id).catch(() => false))) {
      viewShown = true;
      return;
    }
    show({ name: 'connecting', macId: mac.id, back, reauth, status: `Looking for ${mac.name}…` });
    const my = gen;
    // Beside the opening, never in its way: is the phone at home with the home network off for this Mac?
    const lanDue = lanOfferDue(deps, mac).catch(() => false);
    const out = await openMac(deps, mac, back, my, (c) => {
      if (my === gen) update({ status: tryingText(mac, c) });
    }, () => {
      if (my === gen) update({ status: `Looking for ${mac.name}…` });
    });
    if (my !== gen) return; // the user cancelled
    switch (out.kind) {
      case 'navigate':
        // Push registers (or drops a retired row's credential) before the Mac's page loads.
        if (out.backendLinked || out.retired) await extras?.backendLinked();
        if (my !== gen) return;
        if (new URL(out.url).hostname !== out.mac.lan && (await lanDue) && my === gen) {
          offeredLeave = out;
          show({ name: 'lan-offer', macId: out.mac.id, back, reauth });
          return;
        }
        if (my === gen) leaveFor(out);
        return;
      case 'pending':
        showApprove(out.mac, false);
        return;
      case 'revoked':
        show(homeScreen(REVOKED_TEXT[out.why](mac.name)));
        return;
      case 'offline':
        show({ name: 'offline', macId: mac.id, back, reauth, tried: out.tried, message: out.insecure ? TLS_REQUIRED_TEXT : null, insecure: out.insecure === true });
        return;
      case 'error':
        show({ name: 'offline', macId: mac.id, back, reauth, tried: [], message: out.message });
    }
  }

  // ── What the screens can ask for ─────────────────────────────────────

  const actions: Actions = {
    remember(patch) {
      screen = { ...screen, ...patch } as Screen;
    },
    update,
    scan: guard(async () => {
      if (!deps || screen.name !== 'pair') return;
      const my = gen;
      let text: string | null;
      try {
        text = await deps.scanner.scan();
      } catch {
        if (my === gen) update({ error: 'The scanner couldn’t start. Paste the link instead.' });
        return;
      }
      if (my !== gen || text === null) return;
      const read = readPairingLink(text);
      if (read.ok) showConfirm(read.link);
      else update({ error: pairingLinkRefusal(read, 'That QR isn’t an AASC pairing code. Scan the one on your Mac’s devices panel.') });
    }),
    submitLink() {
      if (screen.name !== 'pair') return;
      const read = readPairingLink(screen.linkText);
      if (read.ok) showConfirm(read.link);
      else update({ error: screen.linkText.trim() ? pairingLinkRefusal(read, BAD_LINK_MESSAGE) : 'Paste the pairing link first.' });
    },
    submitManual() {
      if (screen.name !== 'pair') return;
      const result = manualLink({ address: screen.address, port: screen.port, code: screen.code });
      if (result.ok) showConfirm(result.link);
      else update({ manualError: { field: result.field, message: result.message }, manualOpen: true });
    },
    pair: guard(async () => {
      if (!deps || screen.name !== 'confirm' || screen.busy !== null) return;
      const { link, allowLan } = screen;
      const phoneName = cleanLabel(screen.phoneName, 60) || defaultPhoneName();
      const my = gen;
      update({ busy: `Reaching ${link.name}…`, error: null, phoneName });
      const out = await serial(() => pairNewMac(deps, macs, link, { phoneName, allowLan }, (c) => {
        if (my === gen) update({ busy: tryingText(link, c) });
      }));
      if (my !== gen) return;
      if (!out.ok) {
        update({ busy: null, error: out.message });
        return;
      }
      macs = out.macs;
      showApprove(out.mac, false);
    }),
    cancelPair() {
      if (screen.name === 'confirm' && screen.busy !== null) return;
      show(pairScreen());
    },
    cancelApproval: guard(async () => {
      if (!deps || screen.name !== 'approve') return;
      const { mac } = screen;
      stopPoll();
      gen += 1; // drop any check still under way
      const my = gen;
      update({ state: 'cancelling', message: null });
      const out = await serial(() => unpairMac(deps, macs, find(mac.id) ?? mac, { force: true }));
      if (out.done) void deps.views?.drop(mac.id).catch(() => undefined);
      if (my !== gen) return;
      if (out.done) macs = out.macs;
      show(homeScreen('Pairing cancelled.'));
    }),
    checkAgain(macId) {
      const mac = find(macId);
      if (mac) showApprove(mac, true);
      else show(homeScreen(null));
    },
    open: (macId) => guard(async () => {
      const mac = find(macId);
      if (mac) await connect(mac, '/', false);
    })(),
    openSession: (macId, sessionId) => guard(async () => {
      const mac = find(macId);
      // Dec 4 2026: straight to that session's Chat on its computer (the deep link the Mac's page reads).
      if (mac) await connect(mac, deepLinkPath(sessionId, 'conversation'), false);
    })(),
    retry: guard(async () => {
      if (screen.name !== 'offline') return;
      const mac = find(screen.macId);
      if (mac) await connect(mac, screen.back, screen.reauth);
      else show(homeScreen(null));
    }),
    showMacs: () => {
      show(homeScreen(null));
      void account?.refresh();
    },
    showPair: () => show(pairScreen()),
    showSettings: (macId) => show({ name: 'settings', macId, step: 'idle', notice: null }),
    useHomeNetwork: (macId) => guard(async () => {
      const mac = find(macId);
      if (!deps || !mac || screen.name !== 'lan-offer' || screen.macId !== macId) return;
      const { back, reauth } = screen;
      offeredLeave = null;
      await markLanOffered(deps.store, macId).catch(() => undefined);
      await connect(await saveLanAllowed(mac, true), back, reauth);
    })(),
    skipHomeNetwork: (macId) => guard(async () => {
      const leave = offeredLeave;
      if (!deps || screen.name !== 'lan-offer' || !leave || leave.mac.id !== macId) return;
      offeredLeave = null;
      await markLanOffered(deps.store, macId).catch(() => undefined);
      leaveFor(leave);
    })(),
    setLanAllowed: (macId, allowed) => guard(async () => {
      const mac = find(macId);
      if (!deps || !mac) return;
      const next = await saveLanAllowed(mac, allowed);
      const notice = allowed
        ? 'The home network is tried first now, then Tailscale.'
        : next.tailnet ? 'Only Tailscale is used now.' : 'This Mac has no Tailscale address, so it can’t be reached until the home network is allowed again.';
      if (screen.name === 'settings' && screen.macId === macId) update({ notice });
    })(),
    askUnpair: (macId) => {
      // In the list, tapping the row's 🗑 again closes its question; one row asks at a time.
      if (unpairing !== null) return;
      const again = screen.name === 'macs' && screen.unpair?.macId === macId;
      setUnpairStep(macId, again ? 'idle' : 'confirm', true);
    },
    keepPaired: (macId) => {
      setUnpairStep(macId, 'idle');
      // Back on the row's 🗑, not the page title, so the list keeps its place.
      if (screen.name === 'macs') root.querySelector<HTMLElement>(`#unpair-${macId}`)?.focus();
    },
    unpair: (macId, force) => guard(async () => {
      const mac = find(macId);
      if (!deps || !mac || unpairing !== null || (screen.name !== 'settings' && screen.name !== 'macs')) return;
      unpairing = macId;
      setUnpairStep(macId, 'busy');
      let out: Awaited<ReturnType<typeof unpairMac>>;
      try {
        out = await serial(() => unpairMac(deps, macs, find(macId) ?? mac, { force }));
      } finally {
        unpairing = null;
      }
      // The phone has forgotten it, whatever shows now: a list drawn meanwhile must lose it too.
      if (out.done) macs = out.macs;
      // Its kept page goes too (Dec 16 2026).
      if (out.done) void deps.views?.drop(macId).catch(() => undefined);
      // Answer the screen still asking about this Mac (the same one, or the one the lock brought back); any other
      // screen only needs a list without it.
      if (!asksAbout(macId)) {
        if (out.done && screen.name === 'macs') {
          if (macs.length) render(false);
          else show(homeScreen(null));
        }
        return;
      }
      if (!out.done) {
        setUnpairStep(macId, 'unreachable');
        return;
      }
      show(homeScreen(out.toldMac
        ? `Unpaired from ${mac.name}.`
        : `Removed ${mac.name} from this phone. Remove it on the Mac too: Settings → Account.`));
    })(),
    ...extrasActions(),
    ...(account?.actions ?? {
      signInWithGoogle: noop, confirmAccountMatch: noop, cancelAccountMatch: noop, signOutAccount: noop, toggleAccountMenu: noop, refreshAccount: noop, enrollMac: noop,
      askDeleteAccount: noop, confirmDeleteAccount: noop, cancelDeleteAccount: noop,
    }),
    ...(call?.actions ?? { endCall: noop, toggleMute: noop, togglePause: noop, toggleMinimize: noop, retryCall: noop, switchCall: noop, handleCall: noop, retryMic: noop, openCallAdd: noop, removeCallItem: noop, fixCallLine: noop, editCallRow: noop, moveCallRow: noop, removeCallRow: noop, sendCallRows: noop }),
  };

  function openLink(url: string): void {
    if (isAuthCallback(url)) return; // plan 17: the sign-in sheet's own return, not a pairing link
    const read = readPairingLink(url);
    if (read.ok) showConfirm(read.link);
    else show(pairScreen(null, pairingLinkRefusal(read, BAD_LINK_MESSAGE)));
  }

  /** The Mac this phone opened last (signInAndOpen stamps it), else the only one paired. */
  async function lastOrOnlyMac(d: ShellDeps): Promise<SavedMac | undefined> {
    return find((await d.store.get(LAST_MAC_KEY)) ?? '') ?? (macs.length === 1 ? macs[0] : undefined);
  }

  /** The rest of the start once the lock (if any) let it through. */
  async function boot(d: ShellDeps, search: string): Promise<void> {
    if (await extras?.takeShare()) return;
    const callAsk = parseCallRequest(search);
    if (callAsk) {
      // The Mac's page asked for a call: on the Mac it showed, back to the same page afterwards.
      const mac = await lastOrOnlyMac(d);
      if (mac && call) await call.start(mac, callAsk.back, callAsk.session);
      else show(homeScreen(null));
      return;
    }
    const reauth = resumeBack(search) ?? parseReauthRequest(search);
    if (reauth) {
      // The Mac UI sent the WebView back: sign in again on the Mac it showed.
      const mac = await lastOrOnlyMac(d);
      if (mac) await connect(mac, reauth.back, true);
      else show(homeScreen(null));
      return;
    }
    const launch = await d.navigator.launchUrl().catch(() => null);
    if (launch && !isAuthCallback(launch)) {
      const seen = await sha256(launch);
      if (seen !== (await d.store.get(HANDLED_LAUNCH_KEY))) {
        await d.store.set(HANDLED_LAUNCH_KEY, seen);
        openLink(launch);
        return;
      }
    }
    // The phone sent the app back for a notification tap (AASC-19, MainActivity): the tap, held
    // until push starts listening, picks the session. Opening a Mac here would race it. The Mac's
    // page sends it here too (More → Switch AASC, thisPhone.ts), to pick another Mac or pair one.
    const asked = new URLSearchParams(search);
    if (asked.get('tap') === '1') {
      // Nov 27 2026: `switch=1` (the Sessions host line, More → Switch AASC): the page was the computer used last,
      // so its row says "Using now" and the bar goes back to it.
      // Dec 9 2026: a chip of the page's devices switcher asks for one computer; a saved, approved one opens at once.
      const wanted = requestedComputer(asked, macs);
      if (wanted) {
        // Dec 16 2026: its page already loaded in a view comes to the front as it is (the app answers that itself
        // for a chip on a view's page; this is a chip on a page loaded here).
        if (d.views && (await d.views.show(wanted.id).catch(() => false))) {
          viewShown = true;
          return;
        }
        await connect(wanted, '/', false, true);
        return;
      }
      if (asked.get('switch') === '1') {
        const from = find((await d.store.get(LAST_MAC_KEY)) ?? '');
        switchFrom = from?.status === 'active' ? from.id : null;
      }
      show(homeScreen(null));
      return;
    }
    // The Mac used last (or the only one) opens straight away, even with several paired (Oct 21
    // 2026: two saved rows stopped every launch at the list). Not while a pairing waits for approval:
    // signing in would retire it when it re-pairs that Mac (releasedTwins); the list shows it waiting.
    const mac = await lastOrOnlyMac(d);
    if (mac?.status === 'active' && !macs.some((m) => m.status === 'pending')) {
      await connect(mac, '/', false);
      return;
    }
    show(homeScreen(null));
  }

  return {
    async start() {
      if (!deps) {
        show({ name: 'needs-app' });
        return;
      }
      macs = await loadMacs(deps.store);
      await account?.start();
      offLink = deps.navigator.onLinkOpened(openLink);
      // Dec 16 2026: a view's page asked for this page (a reauth, Call AASC, a chip for a computer not loaded):
      // the views are hidden already; this page starts again with that page's question, as when it navigated here.
      // Dec 19 2026: the asking page is that computer's, so a reauth or Call AASC opens it, not the Mac opened last.
      deps.views?.onShell((url, from) => {
        viewShown = false;
        const go = () => deps.navigator.go(url);
        if (from && find(from)) void deps.store.set(LAST_MAC_KEY, from).catch(() => undefined).finally(go);
        else go();
      });
      // A view in front is the Mac in use, also when a chip was answered natively (this page never heard of it).
      deps.views?.onFront((id) => {
        if (find(id)) void deps.store.set(LAST_MAC_KEY, id).catch(() => undefined);
      });
      const search = deps.navigator.search();
      const away = resumeAway(search, Date.now());
      const startRest = () => boot(deps, search);
      if (extras) await extras.start(away !== null ? 'resume' : 'launch', away, startRest);
      else await startRest();
    },
    dispose() {
      extras?.dispose();
      call?.dispose();
      offLink?.();
      stopPoll();
      gen += 1;
    },
    current: () => screen,
  };
}
