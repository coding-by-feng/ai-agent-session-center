import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTerminalLinkHandler, openTerminalUrl, osc8FilePath, TERMINAL_LINK_HANDLER } from './terminalLinkHandler';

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

describe('web links and the session BROWSER tab (Dec 8 2026; every web link since Dec 15 2026)', () => {
  it('any web link goes to the open BROWSER tab; with no tab it still opens the browser', async () => {
    const { setBrowserTabOpener } = await import('./browserUrl');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(openTerminalUrl('http://localhost:5173/')).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);

    const opener = vi.fn();
    const clear = setBrowserTabOpener(opener);
    expect(openTerminalUrl('http://localhost:5173/')).toBe(true);
    expect(openTerminalUrl('https://example.com/docs')).toBe(true);
    expect(opener.mock.calls.map((c) => c[0])).toEqual(['http://localhost:5173/', 'https://example.com/docs']);
    expect(open).toHaveBeenCalledTimes(1);
    clear();
  });

  it('a Cmd or Ctrl click opens the browser even with a BROWSER tab', async () => {
    const { setBrowserTabOpener } = await import('./browserUrl');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const opener = vi.fn();
    const clear = setBrowserTabOpener(opener);
    expect(openTerminalUrl('https://example.com/', new MouseEvent('click', { metaKey: true }))).toBe(true);
    expect(openTerminalUrl('https://example.com/', new MouseEvent('click', { ctrlKey: true }))).toBe(true);
    TERMINAL_LINK_HANDLER.activate(new MouseEvent('click', { metaKey: true }), 'https://example.com/', { start: { x: 1, y: 1 }, end: { x: 9, y: 1 } });
    expect(opener).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(3);
    clear();
  });

  it('a sign-in link (an agent CLI login) still opens the browser, where the person is signed in', async () => {
    const { setBrowserTabOpener } = await import('./browserUrl');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const opener = vi.fn();
    const clear = setBrowserTabOpener(opener);
    for (const url of [
      'https://claude.com/cai/oauth/authorize?code=true&state=x',
      'https://auth.openai.com/authorize?client_id=x',
      'https://accounts.google.com/o/oauth2/v2/auth?x=1',
      'https://github.com/login/device',
    ]) {
      expect(openTerminalUrl(url), url).toBe(true);
    }
    expect(opener).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(4);
    clear();
  });
});

describe('Codex file links: OSC 8 hyperlinks to local paths (Dec 11 2026)', () => {
  const range = { start: { x: 1, y: 1 }, end: { x: 10, y: 1 } };

  it('reads a plain path, ~ and file:// targets, dropping a line suffix', () => {
    expect(osc8FilePath('/Users/k/Movies/renders/x-v2.mp4')).toBe('/Users/k/Movies/renders/x-v2.mp4');
    expect(osc8FilePath('/abs/path/app.py:12')).toBe('/abs/path/app.py');
    expect(osc8FilePath('/abs/path/app.py:12:3')).toBe('/abs/path/app.py');
    expect(osc8FilePath('/abs/doc.md#L40')).toBe('/abs/doc.md');
    expect(osc8FilePath('~/notes/plan.md')).toBe('~/notes/plan.md');
    expect(osc8FilePath('file:///Users/k/My%20Project/%E5%AE%A2%E6%88%B7.md')).toBe('/Users/k/My Project/客户.md');
    expect(osc8FilePath('file://localhost/tmp/a.txt')).toBe('/tmp/a.txt');
  });

  it('opens nothing for other schemes or another host', () => {
    for (const url of ['vscode://file/x', 'mailto:a@b.c', 'javascript:alert(1)', 'file://other-host/x', 'relative/x.md', '/', 'not a URL']) {
      expect(osc8FilePath(url)).toBeNull();
    }
  });

  it('hands a path link to openPath, keeps http on the browser path, and ignores the rest', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const openPath = vi.fn();
    const handler = createTerminalLinkHandler(openPath);
    expect(handler.allowNonHttpProtocols).toBe(true);
    const click = new MouseEvent('click', { clientX: 40, clientY: 50 });

    handler.activate(click, '/Users/k/renders/x.mp4:7', range);
    expect(openPath).toHaveBeenCalledWith('/Users/k/renders/x.mp4', click);

    handler.activate(click, 'https://example.com/', range);
    expect(open).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer');

    handler.activate(click, 'javascript:alert(1)', range);
    handler.activate(click, 'vscode://file/x', range);
    expect(openPath).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
  });
});
