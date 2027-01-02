/**
 * fullControlStore — this phone's Full control, as the Mac last said (Dec 24 2026, lib/phoneFullControl.ts), and the
 * one question on screen. An action that needs it awaits `requireFullControl('Rename a file')`: true at once while it
 * is open, else the sheet asks (FullControlSheet) and answers when it is unlocked or closed.
 */
import { plainError } from '@/lib/requestJson';
import { create } from 'zustand';
import {
  appCanUnlock, askApp, fetchChallenge, loadFullControlStatus, sendProof, type Challenge, type FullControlState,
} from '@/lib/phoneFullControl';

/** `free`: nothing limits this page. `unknown`: not asked yet, or the Mac didn't answer. */
export type FullControlView = 'unknown' | 'free' | 'plain' | 'old-app' | FullControlState;

/** A number from the Mac lives 60 s; one this old is asked for again. */
const CHALLENGE_FRESH_MS = 45_000;

interface Question {
  purpose: string;
  answer: (open: boolean) => void;
}

interface FullControlStore {
  view: FullControlView;
  busy: boolean;
  error: string | null;
  question: Question | null;
  refresh(): Promise<void>;
  unlock(): Promise<void>;
  ask(purpose: string): Promise<boolean>;
  dismiss(): void;
}

let challenge: (Challenge & { at: number }) | null = null;
let lockTimer: ReturnType<typeof setTimeout> | undefined;

const messageOf = (err: unknown): string => plainError(err instanceof Error ? err.message : String(err));

export const useFullControlStore = create<FullControlStore>((set, get) => {
  const opened = (openForMs: number) => {
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => {
      if (get().view === 'open') set({ view: 'locked' });
    }, openForMs);
    const { question } = get();
    set({ view: 'open', error: null, question: null });
    question?.answer(true);
  };
  /** Ahead of the tap: the app takes the question only right after a touch, and the Mac may be far away. */
  const prepare = async () => {
    const got = await fetchChallenge();
    challenge = { ...got, at: Date.now() };
    return challenge;
  };

  return {
    view: 'unknown',
    busy: false,
    error: null,
    question: null,

    async refresh() {
      try {
        const status = await loadFullControlStatus();
        if (!status) { set({ view: 'free', error: null }); return; }
        if (status.state === 'open' && status.encrypted) { opened(status.openForMs); return; }
        if (status.state === 'off') { set({ view: 'off', error: null }); return; }
        if (!status.encrypted) { set({ view: 'plain', error: null }); return; }
        if (!appCanUnlock()) { set({ view: 'old-app', error: null }); return; }
        set({ view: 'locked', error: null });
        await prepare();
      } catch (err) {
        set({ error: messageOf(err) });
      }
    },

    async unlock() {
      if (get().busy) return;
      set({ busy: true, error: null });
      try {
        const now = challenge && Date.now() - challenge.at < CHALLENGE_FRESH_MS ? challenge : await prepare();
        const answer = await askApp(now.nonce, now.device);
        if (answer.state === 'proof') {
          challenge = null;
          opened(await sendProof(now.nonce, answer.proof));
        } else if (answer.state === 'failed') set({ error: answer.message });
      } catch (err) {
        challenge = null;
        const message = messageOf(err);
        await get().refresh();
        if (get().view !== 'open') set({ error: message });
      } finally {
        set({ busy: false });
      }
    },

    async ask(purpose) {
      await get().refresh();
      const { view } = get();
      if (view === 'open' || view === 'free') return true;
      get().question?.answer(false);
      return new Promise<boolean>((answer) => set({ question: { purpose, answer } }));
    },

    dismiss() {
      const { question } = get();
      set({ question: null, error: null });
      question?.answer(false);
    },
  };
});

/** Before an action that needs Full control: true once it is open. `purpose` completes "Unlock to …". */
export function requireFullControl(purpose: string): Promise<boolean> {
  return useFullControlStore.getState().ask(purpose);
}
