// A session's browser never shows AASC's own dashboard (Dec 14 2026 review): loaded there it would be a second,
// loopback-trusted dashboard an agent could drive past its MCP scope. The renderer refused typed addresses only;
// the main process now refuses every way in (agent open/navigate, the tab's own navigation, links and popups).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { isOwnAppAddress, isSessionBrowsableUrl } from '../electron/browserPanePolicy.js';

describe('isOwnAppAddress', () => {
  it('matches every loopback name for the app port', () => {
    for (const u of ['http://localhost:3333/', 'http://127.0.0.1:3333/api/sessions', 'http://[::1]:3333', 'https://localhost:3333', 'http://LOCALHOST:3333', 'http://app.localhost:3333', 'http://127.0.0.2:3333', 'http://0.0.0.0:3333'])
      expect(isOwnAppAddress(u, '3333'), u).toBe(true);
  });

  it('leaves other ports, other hosts and non-web addresses alone', () => {
    for (const u of ['http://localhost:5173/', 'http://localhost/', 'https://example.com:3333/', 'http://192.168.1.5:3333/', 'file:///etc/passwd', 'not a url'])
      expect(isOwnAppAddress(u, '3333'), u).toBe(false);
    expect(isOwnAppAddress('http://localhost/', '80')).toBe(true);
  });

  it('a session page is web only and never the app', () => {
    expect(isSessionBrowsableUrl('http://localhost:5173/', '3333')).toBe(true);
    expect(isSessionBrowsableUrl('http://localhost:3333/', '3333')).toBe(false);
    expect(isSessionBrowsableUrl('javascript:alert(1)', '3333')).toBe(false);
  });
});

describe('browserInstances uses it on every way in', () => {
  it('no bare isBrowsableUrl check is left in the session browser', () => {
    const src = readFileSync(new URL('../electron/browserInstances.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/[^.\w]isBrowsableUrl\(/);
    expect((src.match(/sessionBrowsable\(/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });
});
