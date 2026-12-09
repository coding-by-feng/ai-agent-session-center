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
