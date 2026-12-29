/**
 * What this device does with the saved sessions after a restart. The resume picker and Settings both read and write
 * these; they live in this browser profile, which is the one that reopens the sessions.
 */
const AUTO_RESUME_ALL = 'restore-picker:auto-resume-all';
const LAST_SELECTION = 'restore-picker:last-selection';
const CONTINUE_WORKING = 'restore-picker:continue-working';
const CONTINUED_SAVE = 'restore-picker:continued-save';

const read = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const write = (key: string, value: string): void => {
  try { localStorage.setItem(key, value); } catch { /* private window: asked again next time */ }
};

/** Reopen every session without showing the picker. */
export const getAutoResumeAll = (): boolean => read(AUTO_RESUME_ALL) === '1';
export const setAutoResumeAll = (on: boolean): void => write(AUTO_RESUME_ALL, on ? '1' : '0');

/** Tell the sessions that were working to go on, without a second question. On until switched off. */
export const getContinueWorking = (): boolean => read(CONTINUE_WORKING) !== '0';
export const setContinueWorking = (on: boolean): void => write(CONTINUE_WORKING, on ? '1' : '0');

export function loadLastSelection(): Set<string> | null {
  try {
    const ids: unknown = JSON.parse(read(LAST_SELECTION) ?? 'null');
    return Array.isArray(ids) ? new Set(ids.filter((x): x is string => typeof x === 'string')) : null;
  } catch { return null; }
}
export const saveLastSelection = (ids: ReadonlySet<string>): void => write(LAST_SELECTION, JSON.stringify([...ids]));

interface SavedWhen { exportedAt: number; closedCleanly?: boolean }
/**
 * Do the saved statuses show how the sessions really ended? Only in the save a normal quit makes, and only once: after a
 * crash that follows the restore, the same save would describe turns that have long gone on.
 */
export const savedAtQuit = (s: SavedWhen): boolean => s.closedCleanly === true && read(CONTINUED_SAVE) !== String(s.exportedAt);
export const noteContinued = (s: SavedWhen): void => write(CONTINUED_SAVE, String(s.exportedAt));
