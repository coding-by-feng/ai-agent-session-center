// browserNaming.ts — connects the tab namer (browserTabNames.ts) to the desktop app's browsers (browserControl.ts):
// each page change reaches the namer; its answer goes back as an `ai` name, only if the tab still shows that page.
import type { Session } from '../src/types/session.js';
import type { BrowserControl } from './browserControl.js';
import { createTabNamer, TAB_NAME_CLAUDE_ARGS, TAB_NAME_TIMEOUT_MS, type TabPage } from './browserTabNames.js';
import { runPrint } from './claudePrint.js';

export interface TabNamingDeps {
  getSession(id: string): Session | null;
  /** Tests pass their own; the app asks `claude -p` with a small model. */
  run?(prompt: string): Promise<string>;
}

export function startTabNaming(control: BrowserControl, deps: TabNamingDeps): () => void {
  const current = (key: string, tabId: string): TabPage | null => {
    let tab;
    try {
      tab = control.tabs(key).find((t) => t.id === tabId);
    } catch {
      return null;
    }
    return tab ? { key, tabId, url: tab.url, title: tab.title, nameBy: tab.nameBy, aiNaming: tab.aiNaming } : null;
  };
  const namer = createTabNamer({
    run: deps.run ?? ((prompt) => runPrint('claude', TAB_NAME_CLAUDE_ARGS, prompt, TAB_NAME_TIMEOUT_MS)),
    apply: (key, tabId, name, forUrl) => {
      try {
        control.rename(key, tabId, name, 'ai', forUrl);
      } catch {
        // The tab closed meanwhile.
      }
    },
    naming: (key, tabId, on) => {
      try {
        control.setNaming(key, tabId, on);
      } catch {
        // The tab closed meanwhile.
      }
    },
    current,
    sessionTitle: (key) => {
      const s = deps.getSession(key);
      return s ? (s.title || s.projectName || null) : null;
    },
  });
  const off = control.onPageChanged((e) => {
    if (e.closed) namer.forget(e.key, e.tabId);
    else namer.pageChanged({ key: e.key, tabId: e.tabId, url: e.url, title: e.title, nameBy: e.nameBy, aiNaming: e.aiNaming });
  });
  return () => {
    off();
    namer.dispose();
  };
}
