import { describe, it, expect } from 'vitest';
import {
  APP_DISPLAY_NAME,
  IS_LITE,
  IS_LITE_PLUS,
  editionProfile,
  LITE_NAV_ROUTES,
  LITE_SETTINGS_TABS,
  liteAllowsShortcut,
  liteSessionTabs,
} from './edition';

const TABS = ['project', 'terminal', 'commands', 'conversation', 'aiPopups', 'notes', 'queue', 'agents', 'activity']
  .map((id) => ({ id }));

describe('edition', () => {
  it('is the full app when no build set an edition (tests, harnesses, the npm server)', () => {
    expect(IS_LITE).toBe(false);
    expect(APP_DISPLAY_NAME).toBe('AI Agent Session Center');
  });

  it('is not Lite Plus either', () => {
    expect(IS_LITE_PLUS).toBe(false);
  });

  it('keeps the mandatory top tabs and settings, and nothing else', () => {
    expect([...LITE_NAV_ROUTES]).toEqual(['/', '/history']);
    expect([...LITE_SETTINGS_TABS]).toEqual(['appearance', 'sound', 'translation']);
  });
});

describe('liteSessionTabs', () => {
  it('opens with TERMINAL and COMMANDS, then PROJECT, AI POPUPS and QUEUE, and leaves the rest out', () => {
    expect(liteSessionTabs(TABS).map((t) => t.id)).toEqual(['terminal', 'commands', 'project', 'aiPopups', 'queue']);
  });

  it('adds CONVERSATION for a session with no terminal, which has nothing else to read', () => {
    expect(liteSessionTabs(TABS, false).map((t) => t.id)).toEqual(['terminal', 'commands', 'conversation', 'project', 'aiPopups', 'queue']);
  });
});


describe('liteAllowsShortcut', () => {
  it.each([
    'scrollToBottom', 'terminalToggleAutoScroll', 'switchSession1', 'switchSession9',
    'switchLatestSession', 'jumpToSession', 'switchTabProject', 'switchTabTerminal', 'switchTabCommands', 'switchTabAiPopups', 'switchTabQueue',
    'fileBrowserSearch', 'floatMinimize', 'floatMaximize', 'floatClose',
    // The devices switcher is in Lite (plan 18 stage 2), and so is the key that opens it.
    'switchDevice',
  ])('keeps %s', (actionId) => {
    expect(liteAllowsShortcut(actionId)).toBe(true);
  });

  it.each([
    'terminalRefresh', 'terminalClone', 'terminalFork', 'terminalPopOut', 'switchTabPrompts',
    'switchTabNotes', 'someFutureShortcut',
  ])('leaves out %s', (actionId) => {
    expect(liteAllowsShortcut(actionId)).toBe(false);
  });
});

describe('editionProfile: what each build defines __AASC_EDITION__ as', () => {
  it('reads anything unknown or absent as Full', () => {
    for (const raw of [undefined, '', 'full', 'LITE', 'pro', 42]) {
      expect(editionProfile(raw)).toEqual({
        edition: 'full', isLite: false, isLitePlus: false,
        displayName: 'AI Agent Session Center', navRoutes: ['/', '/history'],
      });
    }
  });

  it('Lite: LIVE and HISTORY', () => {
    expect(editionProfile('lite')).toEqual({
      edition: 'lite', isLite: true, isLitePlus: false,
      displayName: 'AI Agent Session Center Lite', navRoutes: ['/', '/history'],
    });
  });

  it('Lite Plus is Lite (every Lite hide applies) with REVIEW added', () => {
    expect(editionProfile('liteplus')).toEqual({
      edition: 'liteplus', isLite: true, isLitePlus: true,
      displayName: 'AI Agent Session Center Lite Plus', navRoutes: ['/', '/history', '/review'],
    });
  });
});
