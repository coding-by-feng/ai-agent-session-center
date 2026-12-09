import { afterEach, describe, expect, it, vi } from 'vitest';
import { openTerminalUrl, TERMINAL_LINK_HANDLER } from './terminalLinkHandler';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('terminal link handling', () => {
  it('opens long OAuth links directly without xterm confirmation', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const confirm = vi.spyOn(window, 'confirm');
    const oauthUrl = 'https://claude.com/cai/oauth/authorize?code=true&state=exact-state';

    TERMINAL_LINK_HANDLER.activate(
      new MouseEvent('click'),
      oauthUrl,
      { start: { x: 1, y: 1 }, end: { x: 80, y: 1 } },
    );

    expect(confirm).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(oauthUrl, '_blank', 'noopener,noreferrer');
  });

  it('rejects malformed and non-HTTP protocols', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);

    expect(openTerminalUrl('javascript:alert(1)')).toBe(false);
    expect(openTerminalUrl('file:///tmp/secret')).toBe(false);
    expect(openTerminalUrl('not a URL')).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps xterm non-HTTP protocol delivery disabled', () => {
    expect(TERMINAL_LINK_HANDLER.allowNonHttpProtocols).toBe(false);
  });
});

describe('localhost links and the session BROWSER tab (Dec 8 2026)', () => {
  it('a localhost link goes to the open BROWSER tab; other links, or no tab, still open the browser', async () => {
    const { setBrowserTabOpener } = await import('./browserUrl');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(openTerminalUrl('http://localhost:5173/')).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);

    const opener = vi.fn();
    const clear = setBrowserTabOpener(opener);
    expect(openTerminalUrl('http://localhost:5173/')).toBe(true);
    expect(opener).toHaveBeenCalledWith('http://localhost:5173/');
    expect(openTerminalUrl('https://example.com/')).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
    clear();
  });
});
