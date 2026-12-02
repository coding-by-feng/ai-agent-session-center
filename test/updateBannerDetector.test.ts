// Claude Code's "Update installed · /restart to apply" line, spotted in live PTY output (Dec 2 2026).
import { describe, it, expect, beforeEach } from 'vitest';
import { scanUpdateBanner, forgetUpdateBanner, __resetUpdateBannerForTest } from '../server/updateBannerDetector.js';

beforeEach(() => __resetUpdateBannerForTest());

describe('scanUpdateBanner', () => {
  it('fires on the banner, with or without colour codes', () => {
    expect(scanUpdateBanner('t1', '\x1b[32m✔ Update installed · /restart to apply\x1b[0m')).toBe(true);
    expect(scanUpdateBanner('t2', '✔ Update installed · /restart to apply')).toBe(true);
  });

  it('matches words glued together once cursor moves are stripped', () => {
    expect(scanUpdateBanner('t1', '✔\x1b[1CUpdate\x1b[1Cinstalled\x1b[1C·\x1b[1C/restart\x1b[1Cto\x1b[1Capply')).toBe(true);
  });

  it('finds a banner split across two chunks', () => {
    expect(scanUpdateBanner('t1', '✔ Update installed · /rest')).toBe(false);
    expect(scanUpdateBanner('t1', 'art to apply')).toBe(true);
  });

  it('fires once per terminal: a redraw of the same banner is not a new signal', () => {
    expect(scanUpdateBanner('t1', 'Update installed · /restart to apply')).toBe(true);
    expect(scanUpdateBanner('t1', 'Update installed · /restart to apply')).toBe(false);
  });

  it('starts clean for a forgotten (closed) terminal', () => {
    scanUpdateBanner('t1', 'Update installed · /restart to apply');
    forgetUpdateBanner('t1');
    expect(scanUpdateBanner('t1', 'Update installed · /restart to apply')).toBe(true);
  });

  it('ignores ordinary output that mentions an update or /restart', () => {
    expect(scanUpdateBanner('t1', 'npm notice Update available 10.1 → 11.0')).toBe(false);
    expect(scanUpdateBanner('t1', 'type /restart to restart the server')).toBe(false);
  });
});
