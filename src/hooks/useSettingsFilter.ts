/**
 * useSettingsFilter — shows only the Settings sections a search matches (Dec 15 2026). Every settings section is a
 * `.section` block (Settings.module.css); the search renders every tab's content into `root`, then this hides each
 * top-level block whose text does not match (lib/settingsSearch.ts), hides a tab with none left, and marks the
 * matched words with the CSS Custom Highlight API where the browser has it. It runs again when a section's content
 * changes (a list that loads late), so a result never goes stale. Answers how many sections show.
 */
import { useEffect, useState, type RefObject } from 'react';
import { matchesQuery, queryWords } from '@/lib/settingsSearch';

export const HIGHLIGHT_NAME = 'settings-search';

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

function highlightApi(): { registry: HighlightRegistry; Highlight: HighlightCtor } | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Highlight = (globalThis as { Highlight?: HighlightCtor }).Highlight;
  return css?.highlights && Highlight ? { registry: css.highlights, Highlight } : null;
}

function markWords(root: HTMLElement, words: readonly string[]): void {
  const api = highlightApi();
  if (!api) return;
  if (words.length === 0) {
    api.registry.delete(HIGHLIGHT_NAME);
    return;
  }
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node.parentElement?.closest('[hidden]'))) continue;
    const text = (node.nodeValue ?? '').toLowerCase();
    for (const w of words) {
      for (let at = text.indexOf(w); at !== -1; at = text.indexOf(w, at + w.length)) {
        const r = document.createRange();
        r.setStart(node, at);
        r.setEnd(node, at + w.length);
        ranges.push(r);
      }
    }
  }
  api.registry.set(HIGHLIGHT_NAME, new api.Highlight(...ranges));
}

export function useSettingsFilter(root: RefObject<HTMLElement | null>, query: string, sectionClass: string, tabAttr: string): number {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const el = root.current;
    if (!el) return undefined;
    const words = queryWords(query);
    const apply = (): void => {
      let count = 0;
      for (const tab of el.querySelectorAll<HTMLElement>(`[${tabAttr}]`)) {
        const all = [...tab.querySelectorAll<HTMLElement>(`.${sectionClass}`)];
        // Top-level blocks only: a section inside another goes with its parent.
        const blocks = all.filter((s) => !all.some((o) => o !== s && o.contains(s)));
        let visible = 0;
        for (const block of blocks) {
          const hit = matchesQuery(block.textContent ?? '', words);
          block.hidden = !hit;
          if (hit) visible += 1;
        }
        tab.hidden = visible === 0;
        count += visible;
      }
      setShown(count);
      markWords(el, words);
    };
    apply();
    const observer = new MutationObserver((records) => {
      // Our own `hidden` flips are attribute changes: only content changes call for another pass.
      if (records.some((r) => r.type === 'childList' || r.type === 'characterData')) apply();
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      highlightApi()?.registry.delete(HIGHLIGHT_NAME);
    };
  }, [root, query, sectionClass, tabAttr]);
  return shown;
}
