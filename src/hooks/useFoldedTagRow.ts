/**
 * useFoldedTagRow — how many of a row's chips fit on one line, the rest behind "+N" (Dec 24 2026 in RailTagCloud; its own
 * hook since Dec 29 2026, when the phone's Sessions screen began to draw the same rows). The row's label carries
 * `data-rail-tag-label`, each chip `data-rail-tag`, and the row may set `--more-width` for the "+N" chip.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { foldChips, type RailTagChip } from '@/lib/railTags';

/** The "+N" chip's width when the row's --more-width can't be read (jsdom): it is not drawn while the chips are measured. */
const MORE_CHIP_WIDTH = 44;
/** The row's gap when the computed style has none to read (jsdom). */
const DEFAULT_GAP = 4;
const MAX_LINES = 1;

/** What a fold was measured for: the row's width and every chip's words. Any change measures again. */
function signatureOf(width: number, chips: readonly RailTagChip[]): string {
  return `${width}\n${chips.map((c) => `${c.id}\t${c.label}\t${c.count}\t${c.selected ? 1 : 0}`).join('\n')}`;
}

export interface FoldedTagRow {
  rowRef: RefObject<HTMLDivElement | null>;
  /** The chips to draw now. */
  shown: readonly RailTagChip[];
  /** How many a folded row leaves out (0 when all fit). */
  hidden: number;
  /** One layout pass with every chip drawn: "+N" waits for it. */
  measuring: boolean;
}

export function useFoldedTagRow(chips: readonly RailTagChip[], open: boolean): FoldedTagRow {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [fit, setFit] = useState<{ sig: string; count: number } | null>(null);
  const sig = signatureOf(width, chips);
  // Every chip is drawn for one layout pass whenever the fold is out of date, so each can be measured; the fold
  // lands before the browser paints (useLayoutEffect), so the full row never shows. Measured at the folded chips'
  // width, open or not, so Fewer folds to what fits.
  const measuring = fit?.sig !== sig;
  const foldsAt = fit && !measuring ? fit.count : chips.length;

  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!measuring || !el) return;
    const style = getComputedStyle(el);
    const gap = parseFloat(style.columnGap) || DEFAULT_GAP;
    const available = el.getBoundingClientRect().width
      - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    const moreWidth = parseFloat(style.getPropertyValue('--more-width')) || MORE_CHIP_WIDTH;
    const lead = [...el.querySelectorAll<HTMLElement>('[data-rail-tag-label]')].map((n) => n.getBoundingClientRect().width);
    const widths = [...el.querySelectorAll<HTMLElement>('[data-rail-tag]')].map((n) => n.getBoundingClientRect().width);
    const count = foldChips([...lead, ...widths], available, gap, moreWidth, MAX_LINES) - lead.length;
    setFit({ sig, count: Math.max(0, count) });
  }, [measuring, sig]);

  // A wider or narrower row folds again.
  useEffect(() => {
    const el = rowRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const hidden = chips.length - foldsAt;
  return { rowRef, shown: open || hidden === 0 ? chips : chips.slice(0, foldsAt), hidden, measuring };
}
