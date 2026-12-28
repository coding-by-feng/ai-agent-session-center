/**
 * useAccountDeletion — "Delete account…" (Settings › Account › Sync and data). The delete itself is a button on the
 * account's own page, so this computer only waits to hear of it: when it stops waiting, or never sees the return, it
 * must not claim that nothing happened. The User Center holds this, not the page: a deleted account signs this
 * computer out, which takes the account's part of the page away, and Back leaves it; the answer has to outlive both.
 */
import { useEffect, useState } from 'react';
import { useCloudAction, type CloudSession } from '@/components/resources/cloud/cloudSession';
import { cloudApi, type BrowserStepResult } from '@/lib/cloudApi';
import { useT } from '@/stores/languageStore';

const POLL_MS = 2_000;
const WAIT_MS = 600_000;

export function useAccountDeletion(session: CloudSession) {
  const t = useT();
  const action = useCloudAction();
  const email = session.status.connection?.accountEmail ?? null;
  const [step, setStep] = useState<'idle' | 'asking' | 'waiting'>('idle');
  const [notice, setNotice] = useState<string | null>(null);
  const { apply } = session;

  useEffect(() => {
    if (step !== 'waiting' || email === null) return undefined;
    const cut = new AbortController();
    const started = Date.now();
    const words: Readonly<Partial<Record<BrowserStepResult, string>>> = {
      deleted: t('uc.delete.done'),
      'deleted-other': t('uc.delete.other', { email }),
      'deleted-unchecked': t('uc.delete.unchecked'),
    };
    const ask = async (): Promise<void> => {
      while (!cut.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (cut.signal.aborted) return;
        if (Date.now() - started >= WAIT_MS) {
          setStep('idle');
          setNotice(t('uc.delete.notSeen'));
          return;
        }
        const state = await cloudApi.googleState(cut.signal).catch(() => null);
        if (cut.signal.aborted) return;
        if (state === null || state.pending) continue;
        if (state.last?.intent === 'delete') {
          setNotice(words[state.last.result] ?? t('uc.delete.notSeen'));
          // This computer has already forgotten a deleted account: show that. It must outlive this wait.
          if (state.last.result === 'deleted') void cloudApi.status().then(apply, () => {});
        }
        setStep('idle');
        return;
      }
    };
    void ask();
    return () => cut.abort();
    // The wait restarts on `step` alone: `apply` and the words only carry its answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const goToBrowser = () => {
    setNotice(null);
    action.run(
      (binding, signal) => cloudApi.googleStart({ intent: 'delete' }, signal, binding),
      ({ url }) => {
        window.open(url, '_blank', 'noopener');
        setStep('waiting');
      },
    );
  };
  const stop = () => {
    setStep('idle');
    setNotice(t('uc.delete.stopped'));
    void cloudApi.googleCancel().catch(() => {});
  };
  const ask = () => {
    setNotice(null);
    setStep('asking');
  };
  return { step, notice, error: action.error, ready: action.enabled && !action.busy, ask, keep: () => setStep('idle'), goToBrowser, stop };
}

export type AccountDeletion = ReturnType<typeof useAccountDeletion>;
