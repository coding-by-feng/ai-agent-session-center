// The session tab strip's labels share one line (Dec 14 2026): PROJECT and BROWSER carry icon toggles, which, with
// the tab as an inline box, raised their line box and dropped their label ~5px below TERMINAL's. jsdom has no
// layout, so the rule itself is pinned. `align-items` must be explicit: Electron 34's Chromium gives a <button>
// `align-items: flex-start` from its UA sheet.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('session tab strip alignment', () => {
  it('lays every .tab out as a centred flex row', () => {
    const css = readFileSync('src/styles/modules/DetailPanel.module.css', 'utf8');
    const rule = /^\.tab \{([^}]*)\}/m.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/display:\s*inline-flex/);
    expect(rule).toMatch(/align-items:\s*center/);
  });
});
