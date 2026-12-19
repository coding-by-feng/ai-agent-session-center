/**
 * PasskeyOffer — "Use Touch ID next time?" once, right after a password sign-in (Dec 18 2026).
 *
 * Shown only where this browser can use the device's unlock on this address (passkeysUsable) and
 * this browser hasn't added or dismissed it before for this address. Set up adds a passkey
 * (server/passkeys.ts); the server accepts it only within 10 minutes of the password sign-in.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { addThisDevice, clearPasswordSignIn, offerState, passkeysUsable, setOfferState, unlockName } from '@/lib/passkeyClient';
import styles from '@/styles/modules/PasskeyOffer.module.css';

type Phase = 'checking' | 'offer' | 'adding' | 'done' | 'error' | 'hidden';

const DONE_HIDE_MS = 4000;

export default function PasskeyOffer() {
  const [phase, setPhase] = useState<Phase>('checking');
  const [error, setError] = useState('');
  const unlock = unlockName();

  useEffect(() => {
    let live = true;
    void passkeysUsable().then((ok) => {
      if (live) setPhase(ok && offerState() === null ? 'offer' : 'hidden');
    });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (phase !== 'done') return;
    const id = setTimeout(() => setPhase('hidden'), DONE_HIDE_MS);
    return () => clearTimeout(id);
  }, [phase]);

  if (phase === 'checking' || phase === 'hidden') return null;

  async function setUp() {
    setPhase('adding');
    const result = await addThisDevice();
    if (result.success) {
      setOfferState('added');
      clearPasswordSignIn();
      setPhase('done');
    } else if (result.cancelled) {
      setPhase('offer');
    } else {
      setError(result.code === 'NOT_FRESH' ? 'Sign in with the password again, then set it up.' : result.error ?? 'Couldn’t set it up.');
      setPhase('error');
    }
  }

  function dismiss() {
    if (phase === 'offer') setOfferState('dismissed');
    clearPasswordSignIn();
    setPhase('hidden');
  }

  return createPortal(
    <div className={styles.toast} role="status" aria-live="polite">
      <span className={styles.text}>
        {phase === 'done' ? `${unlock} is set up for this address.` : phase === 'error' ? error : `Use ${unlock} next time on this device?`}
      </span>
      {(phase === 'offer' || phase === 'adding') && (
        <button type="button" className={styles.primary} onClick={setUp} disabled={phase === 'adding'}>
          {phase === 'adding' ? 'Setting up…' : 'Set up'}
        </button>
      )}
      <button type="button" className={styles.close} onClick={dismiss} aria-label={phase === 'offer' ? 'Not now, don’t ask again' : 'Close'} title={phase === 'offer' ? 'Don’t ask again' : 'Close'} disabled={phase === 'adding'}>
        ×
      </button>
    </div>,
    document.body,
  );
}
