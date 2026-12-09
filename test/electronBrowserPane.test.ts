// electronBrowserPane.test.ts — the session BROWSER tab's <webview> gate (Dec 8 2026). Pure rules, plus the wiring
// read from source (starting Electron here is not possible).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  BROWSER_PARTITION, GESTURE_WINDOW_MS, browserPermissionAllowed, createGestureGate, hardenWebview, isAllowedRequestUrl, isBrowsableUrl,
} from '../electron/browserPanePolicy.js';

const read = (rel: string): string => readFileSync(join(process.cwd(), rel), 'utf8');

describe('hardenWebview', () => {
  it('strips the preload and Node, sandboxes it and moves it into the browser’s own partition', () => {
    const prefs: Record<string, unknown> = { preload: '/x/preload.cjs', preloadURL: 'file:///x', nodeIntegration: true, contextIsolation: false, sandbox: false, webSecurity: false };
    const params: Record<string, string | undefined> = { src: 'http://localhost:5173/', partition: 'persist:main', preload: 'file:///evil.js' };
    expect(hardenWebview(prefs, params)).toBe(true);
    expect(prefs).toMatchObject({ nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, partition: BROWSER_PARTITION });
    expect(prefs).not.toHaveProperty('preload');
    expect(prefs).not.toHaveProperty('preloadURL');
    expect(params).toMatchObject({ partition: BROWSER_PARTITION });
    expect(params).not.toHaveProperty('preload');
  });

  it('refuses to attach to anything but an http(s) page', () => {
    for (const src of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', 'about:blank', '', undefined]) {
      expect(hardenWebview({}, { src }), String(src)).toBe(false);
    }
  });
});

describe('the page’s permissions and addresses', () => {
  it('no microphone, camera, location or notifications; copy and full screen only', () => {
    for (const p of ['media', 'geolocation', 'notifications', 'midi', 'openExternal', 'clipboard-read']) expect(browserPermissionAllowed(p), p).toBe(false);
    expect(browserPermissionAllowed('clipboard-sanitized-write')).toBe(true);
    expect(browserPermissionAllowed('fullscreen')).toBe(true);
  });

  it('only http and https are browsable', () => {
    expect(isBrowsableUrl('https://example.com')).toBe(true);
    expect(isBrowsableUrl('http://localhost:5173')).toBe(true);
    expect(isBrowsableUrl('file:///x')).toBe(false);
    expect(isBrowsableUrl('nope')).toBe(false);
  });
});

describe('hardening added after the security review (Dec 8 2026)', () => {
  it('drops settings a page’s webpreferences= attribute could carry in', () => {
    const prefs: Record<string, unknown> = { enableBlinkFeatures: 'X', additionalArguments: ['--x'], experimentalFeatures: true, webviewTag: true, plugins: true };
    hardenWebview(prefs, { src: 'http://localhost:5173/' });
    expect(prefs).not.toHaveProperty('enableBlinkFeatures');
    expect(prefs).not.toHaveProperty('additionalArguments');
    expect(prefs).toMatchObject({ experimentalFeatures: false, webviewTag: false, plugins: false });
  });

  it('a page’s requests stay on web schemes: no file:, chrome:, devtools: or app schemes', () => {
    for (const ok of ['http://a/', 'https://a/', 'ws://a/', 'wss://a/', 'blob:http://a/1', 'data:text/plain,x']) expect(isAllowedRequestUrl(ok), ok).toBe(true);
    for (const bad of ['file:///etc/hosts', 'chrome://gpu', 'devtools://x', 'aasc://x', 'nope']) expect(isAllowedRequestUrl(bad), bad).toBe(false);
  });

  it('one popup or download per click or key press, and only just after it', () => {
    let now = 0;
    const gate = createGestureGate(() => now);
    expect(gate.take()).toBe(false); // script, no input yet
    gate.noteInput();
    expect(gate.take()).toBe(true);
    expect(gate.take()).toBe(false); // a second popup from the same click
    gate.noteInput();
    now += GESTURE_WINDOW_MS + 1;
    expect(gate.take()).toBe(false); // too long after the click
  });
});

describe('wiring', () => {
  const main = read('electron/main.ts');
  const pane = read('electron/browserPane.ts');

  it('main.ts installs the gate before the first window, and turns the tag on in exactly two windows', () => {
    const ready = main.slice(main.indexOf('app.whenReady()'));
    expect(ready.indexOf('installBrowserPane()')).toBeGreaterThan(-1);
    expect(ready.indexOf('installBrowserPane()')).toBeLessThan(ready.indexOf('createWindow()'));
    expect(main.match(/webviewTag: true/g)).toHaveLength(2);
  });

  it('every attach goes through hardenWebview; page popups go to the system browser; the pop-out has no preload', () => {
    expect(pane).toMatch(/will-attach-webview[\s\S]*hardenWebview\([\s\S]*event\.preventDefault\(\)/);
    expect(pane).toMatch(/setWindowOpenHandler[\s\S]*shell\.openExternal[\s\S]*action: 'deny'/);
    expect(pane).toMatch(/setPermissionRequestHandler/);
    const popout = pane.slice(pane.indexOf('function openBrowserWindow'), pane.indexOf('export function installBrowserPane'));
    expect(popout).toMatch(/partition: BROWSER_PARTITION/);
    expect(popout).not.toMatch(/preload/);
  });

  it('the review’s gates are wired: click gate, main-frame scheme stop, request filter, no file:, gated downloads, address title', () => {
    expect(pane).toMatch(/setWindowOpenHandler[\s\S]*gate\.take\(\)/);
    expect(pane).toMatch(/'input-event'[\s\S]*noteInput\(\)/);
    expect(pane).toMatch(/did-start-navigation[\s\S]*isMainFrame[\s\S]*contents\.stop\(\)/);
    expect(pane).toMatch(/webRequest\.onBeforeRequest\([\s\S]*isAllowedRequestUrl/);
    expect(pane).toMatch(/protocol\.handle\('file'/);
    expect(pane).toMatch(/'will-download'[\s\S]*\.take\(\)[\s\S]*event\.preventDefault\(\)/);
    expect(pane).toMatch(/'page-title-updated'[\s\S]*preventDefault/);
  });
});
