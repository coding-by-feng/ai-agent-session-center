// openAiPopup.test.ts — which windows have a session panel to show a saved AI popup in.
import { afterEach, describe, expect, it } from 'vitest';
import { hasSessionPanel } from './openAiPopup';

const at = (url: string): boolean => {
  window.history.replaceState(null, '', url);
  return hasSessionPanel();
};
afterEach(() => window.history.replaceState(null, '', '/'));

describe('hasSessionPanel', () => {
  it('is true in the dashboard and in a session’s own window', () => {
    expect(at('/')).toBe(true);
    expect(at('/?popout=session')).toBe(true);
  });

  it('is false in windows without a session panel', () => {
    expect(at('/?popout=terminal')).toBe(false);
    expect(at('/?popout=project')).toBe(false);
    expect(at('/project-browser')).toBe(false);
  });
});
