// callFocusPrefs.ts — what the calls focus panel remembers on this device (Dec 24 2026, voice-ui-spec Part 5): open or
// not, the view (2D call avatars, 3D, ☰ list) and which "+N more" folds were opened. uiStore holds them; this file only
// reads and writes localStorage, so uiStore stays small.
export type CallFocusView = '2d' | '3d' | 'list';

/** The rail's 📞N: the focus panel's way in, and where focus returns when it closes. */
export const RAIL_CALLS_TEST_ID = 'rail-calls-button';

export const CALL_FOCUS_OPEN_KEY = 'call-focus-open';
export const CALL_FOCUS_VIEW_KEY = 'call-focus-view';
export const CALL_FOCUS_EXPANDED_KEY = 'call-focus-expanded';
/** The rail CALLS frame's "+N paused" was opened (Dec 24 2026). */
export const RAIL_CALLS_EXPANDED_KEY = 'rail-calls-expanded';

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore: private mode */
  }
};

export const loadCallFocusOpen = (): boolean => read(CALL_FOCUS_OPEN_KEY) === '1';
export const saveCallFocusOpen = (open: boolean): void => write(CALL_FOCUS_OPEN_KEY, open ? '1' : null);

export function loadCallFocusView(): CallFocusView {
  const v = read(CALL_FOCUS_VIEW_KEY);
  return v === '3d' || v === 'list' ? v : '2d';
}
export const saveCallFocusView = (view: CallFocusView): void => write(CALL_FOCUS_VIEW_KEY, view === '2d' ? null : view);

export function loadCallFocusExpanded(): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(read(CALL_FOCUS_EXPANDED_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 200) : []);
  } catch {
    return new Set();
  }
}
export const saveCallFocusExpanded = (ids: ReadonlySet<string>): void =>
  write(CALL_FOCUS_EXPANDED_KEY, ids.size === 0 ? null : JSON.stringify([...ids]));

export const loadRailCallsExpanded = (): boolean => read(RAIL_CALLS_EXPANDED_KEY) === '1';
export const saveRailCallsExpanded = (open: boolean): void => write(RAIL_CALLS_EXPANDED_KEY, open ? '1' : null);
