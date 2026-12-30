/**
 * ExplainPopover — ✦ Explain's popup in the AGENTS tab (Dec 3 2026).
 *
 *   ┌ ✦ Explain  Bash · fork · 19:42:35 ─────────────────── ✕ ┐
 *   │ [Simple]  Detailed                                       │
 *   │ What the step does and why, in plain words (scrolls)    │
 *   │ Open in AI popups                     Ask again   Copy   │
 *   └──────────────────────────────────────────────────────────┘
 *
 * Portaled to <body> at the button that opened it, flipped and pulled inside the window (placeMenu). Esc, ✕ or
 * a click outside closes it; focus goes back to that button. Each depth is asked once, on first show: the
 * answers, and their saving to AI POPUPS, live in stepExplainStore, so closing this early loses nothing.
 * Lazy-loaded by AgentsTab (it brings react-markdown).
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type AnchorHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import Tabs from '@/components/ui/Tabs';
import { placeMenu } from '@/lib/menuPlacement';
import { EXPLAIN_DEPTHS, EXPLAIN_DEPTH_LABEL, explainKey, type ExplainDepth, type ExplainSubject } from '@/lib/stepExplain';
import { hasSessionPanel, openAiPopup } from '@/lib/openAiPopup';
import { useIsMobile } from '@/lib/platform';
import { useStepExplainStore, type ExplainAnswer } from '@/stores/stepExplainStore';
import CopyTextButton from './CopyTextButton';
import styles from '@/styles/modules/ExplainPopover.module.css';

export interface ExplainPopoverProps {
  /** Kept stable while shown: a new subject is a new question. */
  subject: ExplainSubject;
  /** The button that opened it: where it sits, and where focus returns. */
  anchor: HTMLElement;
  onClose: () => void;
}

// Links open in a new tab; react-markdown (no rehype-raw) already drops raw HTML and javascript: URLs.
const MD_COMPONENTS = {
  a: ({ children, href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a>
  ),
};

function AnswerBody({ answer, onRetry }: { answer: ExplainAnswer | undefined; onRetry: () => void }) {
  if (!answer || answer.status === 'loading') {
    return (
      <p className={styles.status} role="status">
        <span className={styles.spinner} aria-hidden="true" />
        Explaining…
      </p>
    );
  }
  if (answer.status === 'error') {
    return (
      <div className={styles.error} role="alert">
        <p className={styles.errorText}>{answer.error}</p>
        <Button size="sm" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  return (
    <div className={styles.answer}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>{answer.text}</ReactMarkdown>
    </div>
  );
}

/** Opens the saved answer in the session's AI POPUPS tab. */
function SavedLink({ sessionId, uuid, onClose }: { sessionId: string; uuid: string; onClose: () => void }) {
  return (
    <button
      type="button"
      className={styles.savedLink}
      title="Every explanation is saved in this session's AI POPUPS tab"
      onClick={() => void openAiPopup(sessionId, uuid, onClose)}
    >
      Open in AI popups
    </button>
  );
}

export default function ExplainPopover({ subject, anchor, onClose }: ExplainPopoverProps) {
  const [depth, setDepth] = useState<ExplainDepth>('simple');
  const ask = useStepExplainStore((s) => s.ask);
  const answer = useStepExplainStore((s) => s.answers.get(explainKey(subject.sessionId, subject.target, depth)));
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // A phone and a pop-out have no AI POPUPS tab beside this one: there it only says where the answer went.
  const isPhone = useIsMobile();
  const [panel] = useState(hasSessionPanel);

  // A depth is asked the first time it shows; a kept or saved answer costs nothing.
  useEffect(() => {
    void ask(subject, depth);
  }, [ask, subject, depth]);

  // Placed at its button, and again when it or the window changes size or the panel scrolls.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const place = () => {
      // Its button left the page (its row rolled off the log, its card was dropped): nothing to sit by.
      if (!anchor.isConnected) {
        onClose();
        return;
      }
      // Its full height, read without lifting the cap: lifting it would scroll the answer back to the top.
      const panel = el.querySelector<HTMLElement>('[role="tabpanel"]');
      const height = el.offsetHeight + (panel ? panel.scrollHeight - panel.clientHeight : 0);
      const pos = placeMenu(
        anchor.getBoundingClientRect(),
        { width: el.offsetWidth, height },
        { width: window.innerWidth, height: window.innerHeight },
        'end',
      );
      el.style.top = `${pos.top}px`;
      el.style.left = `${pos.left}px`;
      el.style.maxHeight = `${pos.maxHeight}px`;
    };
    // Its own answer scrolling doesn't move it.
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && el.contains(e.target))) place();
    };
    place();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    ro?.observe(el);
    // A removed button resizes to nothing, so this also hears it leave.
    ro?.observe(anchor);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [anchor, onClose]);

  // Esc or a press outside closes it (not one on its own button: that button toggles it).
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target || ref.current?.contains(target) || anchor.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Only the popup closes: the panel behind it keeps its own Esc.
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [anchor, onClose]);

  // Focus moves in on open and back to the button on close, unless the person moved it elsewhere.
  useEffect(() => {
    const el = ref.current;
    el?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if (anchor.isConnected && (!active || active === document.body || el?.contains(active))) {
        anchor.focus({ preventScroll: true });
      }
    };
  }, [anchor]);

  const again = () => void ask(subject, depth, { again: true });
  const done = answer?.status === 'done' ? answer : null;

  return createPortal(
    <div ref={ref} className={styles.popover} role="dialog" aria-labelledby={titleId} tabIndex={-1} data-testid="explain-popover">
      <div className={styles.head}>
        <h2 id={titleId} className={styles.title} title={subject.title}>
          <span className={styles.glyph} aria-hidden="true">✦</span>
          Explain <span className={styles.what}>{subject.title}</span>
        </h2>
        <IconButton size="sm" label="Close" ariaLabel="Close the explanation" onClick={onClose}>
          <span aria-hidden="true">✕</span>
        </IconButton>
      </div>
      <Tabs
        tabs={EXPLAIN_DEPTHS.map((d) => ({
          id: d,
          label: EXPLAIN_DEPTH_LABEL[d],
          content: d === depth ? <AnswerBody answer={answer} onRetry={again} /> : null,
        }))}
        activeTab={depth}
        onTabChange={(id) => setDepth(id as ExplainDepth)}
        containerClassName={styles.tabs}
        tabListClassName={styles.tabList}
        tabClassName={styles.tab}
        activeTabClassName={styles.tabActive}
        panelClassName={styles.panel}
      />
      {done && (
        <div className={styles.foot}>
          {done.againError && (
            <p className={styles.againError} role="alert">
              {done.againError}
            </p>
          )}
          {done.logUuid && panel && !isPhone ? (
            <SavedLink sessionId={subject.sessionId} uuid={done.logUuid} onClose={onClose} />
          ) : (
            <span className={styles.saved}>{done.logUuid ? 'Saved to AI popups' : 'Not saved: this browser has no storage'}</span>
          )}
          <Button size="sm" onClick={again} disabled={done.refreshing}>
            {done.refreshing ? 'Asking…' : 'Ask again'}
          </Button>
          <CopyTextButton text={done.text} ariaLabel="Copy the explanation" />
        </div>
      )}
    </div>,
    document.body,
  );
}
