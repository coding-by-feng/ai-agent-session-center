import type { ILinkHandler } from '@xterm/xterm';
import { isLocalDevUrl, openInBrowserTab } from '@/lib/browserUrl';

/**
 * Open a terminal hyperlink without letting xterm fall back to its built-in
 * confirmation dialog. Electron's setWindowOpenHandler routes this window.open
 * call to shell.openExternal; regular browsers keep the normal new-tab path.
 * A localhost link goes to the session's BROWSER tab instead, where there is one.
 */
export function openTerminalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  } catch {
    return false;
  }

  // A page served by this computer (a dev server) shows in the session's BROWSER tab, when one is open (Dec 8 2026).
  if (isLocalDevUrl(url) && openInBrowserTab(url)) return true;
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
}

/** Override xterm's default OSC 8 handler, which otherwise calls confirm(). */
export const TERMINAL_LINK_HANDLER: ILinkHandler = {
  activate(_event, url) {
    openTerminalUrl(url);
  },
  allowNonHttpProtocols: false,
};

/**
 * The local path an OSC 8 hyperlink points at, or null (Dec 11 2026). Codex prints its file links
 * (`[app.py](/abs/path/app.py:12)`, as its own prompt asks) as OSC 8 hyperlinks whose target is a
 * plain path, so the visible label is often a bare name the label-reading file provider can't find.
 * Takes `/abs`, `~/…` and `file:///abs` (percent-decoded); drops a `:line[:col]` or `#L12` suffix.
 * Every other scheme (vscode:, mailto:, javascript:, …) is null: it is never opened.
 */
export function osc8FilePath(url: string): string | null {
  let path = url.trim();
  if (/^file:\/\//i.test(path)) {
    try {
      const parsed = new URL(path);
      if (parsed.host && parsed.host !== 'localhost') return null;
      path = decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
  }
  if (!path.startsWith('/') && !path.startsWith('~/')) return null;
  path = path.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/(?::\d+){1,2}$/, '');
  return path.length > 1 ? path : null;
}

/**
 * The link handler for a terminal of this computer (Dec 11 2026): http(s) as TERMINAL_LINK_HANDLER;
 * a local path (osc8FilePath) goes to `openPath`, which opens the File-Open Chooser; anything else
 * is ignored. Non-HTTP delivery is on so xterm hands those links over at all (it dropped them).
 * Another computer's terminal keeps TERMINAL_LINK_HANDLER: its paths are on that computer.
 */
export function createTerminalLinkHandler(openPath: (path: string, event: MouseEvent) => void): ILinkHandler {
  return {
    activate(event, url) {
      if (/^https?:\/\//i.test(url.trim())) {
        openTerminalUrl(url);
        return;
      }
      const path = osc8FilePath(url);
      if (path) openPath(path, event);
    },
    allowNonHttpProtocols: true,
  };
}
