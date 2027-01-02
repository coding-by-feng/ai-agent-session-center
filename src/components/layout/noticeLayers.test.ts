// Jan 2 2027: the "update ready" card sat under the open session's panel, so it was hidden most of the time.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const layer = (file: string, rule: string): number => {
  const css = readFileSync(resolve(process.cwd(), `src/styles/modules/${file}.module.css`), 'utf8');
  const body = css.match(new RegExp(`\\.${rule} \\{[^}]*?z-index:\\s*(\\d+)`))?.[1];
  return Number(body);
};

describe('notices over the dashboard', () => {
  it.each([['UpdateReadyBanner', 'card'], ['ReconnectingNotice', 'notice']])('%s is above an open session and below dialogs', (file, rule) => {
    const session = layer('DetailPanel', 'detailOverlay');
    expect(session).toBeGreaterThan(0);
    expect(layer(file, rule)).toBeGreaterThan(session);
    expect(layer(file, rule)).toBeLessThan(layer('Modal', 'overlay'));
  });
});
