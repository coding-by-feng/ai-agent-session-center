/**
 * FirstRunGuide — the "Getting started" card above the LIVE board
 * (lib/firstRunGuide.ts). One chip per step, ticked as the user does it, and
 * one line for the step on show: the next one not done, or the chip pressed.
 * Show me rings the real control (lib/guideHighlight.ts); ✕ closes it for good.
 *
 * In the page flow where the one-time tip sits (the tip waits while this is
 * up), so it pushes the board down instead of covering it, and the top bar's
 * sideways scroll cannot clip it.
 */
import { lazy, Suspense, useId, useState } from 'react';
import { guideSteps, nextGuideStep, type GuideStep, type GuideStepId } from '@/lib/firstRunGuide';
import { highlightGuideTarget } from '@/lib/guideHighlight';
import { openSessionPanel } from '@/lib/liveSession';
import { IS_LITE } from '@/lib/edition';
import { SKILL_SUITES_MODAL, skillsStepOffered } from '@/lib/skillSuites';
import { useUiStore } from '@/stores/uiStore';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { useSessionStore } from '@/stores/sessionStore';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import styles from '@/styles/modules/FirstRunGuide.module.css';

// Dec 23 2026: the dialog and its catalog load only when the suites open, never with the LIVE page.
const SkillSuitesDialog = lazy(() => import('@/components/resources/SkillSuitesDialog'));

const SKILLS = skillsStepOffered(IS_LITE);
const STEPS = guideSteps(IS_LITE, { skills: SKILLS });

interface FirstRunGuideProps {
  /** The board's first card: Show me on Queue opens it when no session is chosen. */
  firstSessionId: string | null;
}

export default function FirstRunGuide({ firstSessionId }: FirstRunGuideProps) {
  const done = useFirstRunGuideStore((s) => s.done);
  const dismiss = useFirstRunGuideStore((s) => s.dismiss);
  const suitesOpen = useUiStore((s) => s.activeModal === SKILL_SUITES_MODAL);
  const [picked, setPicked] = useState<GuideStepId | null>(null);
  const headingId = useId();

  const shown: GuideStep =
    STEPS.find((s) => s.id === picked) ?? nextGuideStep(STEPS, done) ?? STEPS[STEPS.length - 1];
  const doneCount = STEPS.filter((s) => done.has(s.id)).length;

  const showMe = () => {
    // Skills (Dec 8 2026) has no control to ring: its button (Choose skills…) opens the suites.
    if (shown.target === 'skills') {
      useUiStore.getState().openModal(SKILL_SUITES_MODAL);
      return;
    }
    if (shown.target === 'queue') {
      // The queue lives in a session's panel: open the chosen session (a
      // minimized panel comes back), else the board's first card.
      const target = useSessionStore.getState().selectedSessionId ?? firstSessionId;
      if (target) openSessionPanel(target);
    }
    highlightGuideTarget(shown.target);
  };

  return (
    <section className={styles.guide} aria-labelledby={headingId}>
      <div className={styles.head}>
        <h2 id={headingId} className={styles.title}>
          Getting started <span className={styles.progress}>· {doneCount} of {STEPS.length}</span>
        </h2>
        <IconButton
          label="Close guide"
          ariaLabel="Close the getting-started guide"
          description="It stays closed. The ? panel can bring it back."
          size="sm"
          onClick={dismiss}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </IconButton>
      </div>

      <ol className={styles.chips}>
        {STEPS.map((step, i) => {
          const isDone = done.has(step.id);
          return (
            <li key={step.id}>
              <button
                type="button"
                className={styles.chip}
                aria-pressed={shown.id === step.id}
                data-done={isDone ? '' : undefined}
                onClick={() => setPicked(step.id)}
              >
                <span className={styles.mark} aria-hidden="true">{isDone ? '✓' : i + 1}</span>
                {step.chip}
                {isDone && <span className={styles.srOnly}>, done</span>}
              </button>
            </li>
          );
        })}
      </ol>

      <div className={styles.current}>
        <p className={styles.text}>
          <strong className={styles.lead}>{shown.lead}:</strong> {shown.text}
        </p>
        <Button size="sm" onClick={showMe}>{shown.target === 'skills' ? 'Choose skills…' : 'Show me'}</Button>
      </div>
      {SKILLS && suitesOpen && (
        <Suspense fallback={null}>
          <SkillSuitesDialog />
        </Suspense>
      )}
    </section>
  );
}
