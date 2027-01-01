// screen.ts — the shell's screens as data, and what a screen can ask the app to do (AASC-17).
import type { RowsTo, SaidRow } from '../saidRows.js';
import type { AccountMac } from '../accountMacs.js';
import type { Candidate } from '../connectionPlan.js';
import type { DeviceNoun } from '../formFactor.js';
import type { MacSessions } from '../allSessions.js';
import type { Reach } from '../macReach.js';
import type { ManualEntry } from '../manualEntry.js';
import type { RawShare } from '../native.js';
import type { PairingLink } from '../pairingLink.js';
import type { SavedMac } from '../savedMacs.js';
import type { ShareTarget } from '../shareToQueue.js';
import type { CallProgress, CallTranscriptLine, CentralOnScreen } from '../voiceCall.js';
import type { AddedItem } from '../callAdd.js';
import type { CallRow } from '../openCalls.js';

export type ApproveState = 'waiting' | 'unreachable' | 'stalled' | 'refused' | 'error' | 'cancelling';
export type UnpairStep = 'idle' | 'confirm' | 'busy' | 'unreachable';
/** Plan 17: an account Mac's row — connecting, couldn't be reached (Offline), or refused. */
export type EnrollStep = 'busy' | 'offline' | 'failed';
export type ShareStep = 'pick-mac' | 'loading' | 'pick-session' | 'sending' | 'done' | 'error';

export type Screen =
  | { name: 'needs-app' }
  | {
      name: 'pair';
      notice: string | null;
      error: string | null;
      linkText: string;
      /** The typed-code form, flat so each field is kept on its own. */
      address: string;
      port: string;
      code: string;
      manualOpen: boolean;
      manualError: { field: keyof ManualEntry; message: string } | null;
      /** Plan 17: Sign in with Google under way / why it failed. */
      accountBusy?: boolean;
      accountError?: string | null;
    }
  | { name: 'confirm'; link: PairingLink; allowLan: boolean; phoneName: string; busy: string | null; error: string | null }
  /** Holds the Mac itself: a refusal removes it from the list while this screen still names it. */
  | { name: 'approve'; mac: SavedMac; state: ApproveState; message: string | null }
  /** `unpair`: the row asking "Unpair from …?" (Oct 20 2026); one row at a time. */
  | {
      name: 'macs';
      notice: string | null;
      unpair?: { macId: string; step: Exclude<UnpairStep, 'idle'> } | null;
      /** Plan 17: the account row's menu (Sign out, Delete AASC Cloud account…) is open. */
      accountMenu?: boolean;
      /** Plan 17: connecting to one of the account's Macs; `message` is the status line or what went wrong. */
      enroll?: { deviceId: string; step: EnrollStep; message: string | null } | null;
      /**
       * Nov 27 2026: opened as the switcher (`?tap=1&switch=1`) from this saved computer's page: its row says "Using now"
       * and the bar goes back to it.
       */
      switchFrom?: string | null;
    }
  | { name: 'settings'; macId: string; step: UnpairStep; notice: string | null }
  | { name: 'connecting'; macId: string; back: string; reauth: boolean; status: string }
  /** Nov 10 2026: the Mac answered on its home address with the home network off (lanOffer.ts); asked once. */
  | { name: 'lan-offer'; macId: string; back: string; reauth: boolean }
  /** `insecure` (Dec 24 2026): nothing answered because a path needs encryption: the screen offers Pair again. */
  | { name: 'offline'; macId: string; back: string; reauth: boolean; tried: Candidate[]; message: string | null; insecure?: boolean }
  /** AASC-21: an item shared from another app, on its way to a session's queue (paused). */
  | {
      name: 'share';
      share: RawShare;
      step: ShareStep;
      macId: string | null;
      origin: string | null;
      targets: ShareTarget[];
      message: string | null;
      added: boolean;
    }
  /**
   * Review M2: before the sign-in sheet opens, the code the backend's confirm page will show for this sign-in's
   * challenge. Only the code (not secret); the verifier, challenge and state stay in accountWiring's memory.
   */
  | { name: 'account-match'; code: string; busy: boolean }
  /** Nov 20 2026: "Delete your AASC Cloud account?", asked before anything opens. Continue leads to `account-match`. */
  | { name: 'account-delete' }
  /** AASC-21: the biometric lock; what follows the unlock is the app's, not the screen's. */
  | { name: 'locked'; busy: boolean; failed: boolean }
  /** AASC-21 / AASC-19: this phone's own settings (lock, notifications). */
  | { name: 'phone'; notice: string | null }
  /**
   * Nov 15 2026: a voice call to AASC on `macId`; `back` is the Mac page to return to. `now` is the clock the screen
   * draws (redrawn each second while live); `lines` the transcript so far.
   */
  | {
      name: 'call';
      macId: string;
      back: string;
      /** A call to this one session (Dec 2 2026); absent for a call to the Voice central. */
      session?: { id: string; title: string };
      phase: 'starting' | 'live' | 'ended' | 'failed';
      message: string | null;
      muted: boolean;
      /** Pause: mic off and AASC silent; the call and its clock carry on. */
      paused: boolean;
      /** The phone's microphone gives no sound though the call should hear it (iOS, Dec 27 2026). */
      micSilent?: boolean;
      /** The Mac's line to Google is down and coming back (Dec 27 2026): nothing said is heard yet. */
      lineDown?: boolean;
      /** What was said on a session call that has not reached the session yet (Dec 27 2026). */
      unsent?: string;
      /** The same as rows the person can change (Jan 2 2027, saidRows.ts); empty from a Mac from before them. */
      rows?: SaidRow[];
      /** Why the last change to them, or sending them, didn't happen. */
      rowsNotice?: string | null;
      rowsSending?: RowsTo | null;
      /** Collapsed to the compact bar (clock, Pause, Mute, End); the transcript is hidden. */
      minimized: boolean;
      lines: CallTranscriptLine[];
      /** What the Voice central is doing (Nov 22 2026), read from the Mac while live; null until the first read. */
      central: CentralOnScreen | null;
      /** The sessions it handed work to during this call, newest first. */
      tasks: CallProgress['tasks'];
      /** Nov 24 2026: what ＋ Add put on the Mac for the person's next question (the Mac's list). */
      pending: AddedItem[];
      /** Files being sent to the Mac now. */
      adding: number;
      /** Why the last thing added didn't make it, or null. */
      addNotice: string | null;
      startedAt: number | null;
      now: number;
      /** This phone's open calls, for the list on the page (Dec 24 2026); shown when there are several. */
      calls: CallRow[];
    };

export type ScreenName = Screen['name'];

export interface Actions {
  /** Keep what the user typed on the current screen (no re-render). */
  remember(patch: Partial<Record<string, unknown>>): void;
  /** Change the current screen's state and draw it again (focus stays where it was). */
  update(patch: Partial<Record<string, unknown>>): void;
  scan(): void;
  submitLink(): void;
  submitManual(): void;
  pair(): void;
  cancelPair(): void;
  cancelApproval(macId: string): void;
  checkAgain(macId: string): void;
  open(macId: string): void;
  /** Dec 4 2026: open `sessionId` on that computer (its Chat), from the list's session rows. */
  openSession(macId: string, sessionId: string): void;
  retry(): void;
  showMacs(): void;
  showPair(): void;
  showSettings(macId: string): void;
  setLanAllowed(macId: string, allowed: boolean): void;
  /** The home-network offer: turn it on and open the Mac over it. */
  useHomeNetwork(macId: string): void;
  /** The home-network offer: keep it off and open the Mac as already found. */
  skipHomeNetwork(macId: string): void;
  askUnpair(macId: string): void;
  unpair(macId: string, force: boolean): void;
  keepPaired(macId: string): void;
  shareTo(macId: string): void;
  shareSession(sessionId: string): void;
  finishShare(): void;
  unlock(): void;
  showPhone(): void;
  setLockEnabled(enabled: boolean): void;
  setRelockMinutes(minutes: number): void;
  /** Plan 17: AASC Cloud sign-in and the account's Macs. */
  signInWithGoogle(): void;
  /** Review M2: the codes match: open the sign-in sheet. */
  confirmAccountMatch(): void;
  cancelAccountMatch(): void;
  signOutAccount(): void;
  /** Nov 20 2026: Delete AASC Cloud account… (the menu), then the confirm step's Continue and Cancel. */
  askDeleteAccount(): void;
  confirmDeleteAccount(): void;
  cancelDeleteAccount(): void;
  toggleAccountMenu(): void;
  refreshAccount(): void;
  enrollMac(deviceId: string): void;
  /** Nov 15 2026: the voice call screen. End also leaves for the Mac's page. */
  endCall(): void;
  toggleMute(): void;
  /** Try microphone again (Dec 27 2026). */
  retryMic(): void;
  togglePause(): void;
  toggleMinimize(): void;
  retryCall(): void;
  /** Dec 24 2026, several calls: go to one (Resume), or open the page of the session that waits for an answer. */
  switchCall(key: string): void;
  handleCall(key: string): void;
  /** Nov 24 2026: the ＋ Add sheet (callAddSheet.ts), and taking one added thing back. */
  openCallAdd(): void;
  removeCallItem(id: string): void;
  /** Jan 2 2027: the "Not sent yet" rows (callRowActions.ts). */
  editCallRow(id: string): void;
  moveCallRow(id: string, by: -1 | 1): void;
  removeCallRow(id: string): void;
  sendCallRows(to: RowsTo): void;
  /** Dec 8 2026: ✎ on one of your transcript lines: fix the words speech-to-text got wrong. */
  fixCallLine(text: string): void;
}

/** Plan 17: the signed-in AASC Cloud account, as the screens show it (nothing secret). */
export interface AccountView {
  email: string | null;
  /** The account's Macs no saved row has yet. */
  macs: AccountMac[];
  /** Has the account listed any Mac at all (saved here or not)? */
  listedAny: boolean;
  /** `unavailable`: AASC Cloud didn't answer. `unreadable`: this phone couldn't read its own sign-in, so nothing was asked. */
  status: 'loading' | 'ready' | 'unavailable' | 'unreadable';
  /** This build has the sign-in sheet, which deleting the account finishes in. */
  canDelete: boolean;
}

/** This phone's lock, when the app has biometrics wired (null: no lock on this build). */
export interface LockView {
  available: boolean;
  enabled: boolean;
  relockAfterMinutes: number;
}

export interface ScreenContext {
  macs: readonly SavedMac[];
  scannerAvailable: boolean;
  actions: Actions;
  lock: LockView | null;
  /** What the phone settings say about notifications. */
  pushNote: string;
  /** What the screens call this device: "this phone", "this iPad", "this tablet" (formFactor.ts). */
  device: DeviceNoun;
  /** Plan 17: the signed-in account, or null. */
  account: AccountView | null;
  /** Plan 17: this build has the sign-in sheet and no account is signed in. */
  canSignIn: boolean;
  /** Nov 27 2026: which rows of the list answered (macReach.ts); a row not in it has no answer yet. */
  reach: ReadonlyMap<string, Reach>;
  /** Dec 4 2026: each saved computer's sessions (allSessions.ts); a computer not in it isn't being asked. */
  sessions: ReadonlyMap<string, MacSessions>;
}
