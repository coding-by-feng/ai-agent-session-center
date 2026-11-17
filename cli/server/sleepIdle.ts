/**
 * `aasc-server sleep-idle [off|<minutes>|status] [--json]` (Nov 17 2026): should a session left idle have
 * its CLI closed, to free the memory it holds?
 *
 * This is the "Sleep idle sessions" setting (server/sessionSleep.ts), off by default. Its routes answer
 * the server's own machine only, so a dashboard opened from another device never shows it, and a
 * headless server has no screen: this is its only switch, and the step `doctor` gives a small box
 * (boxChecks.ts). It reads and writes the running server's setting (GET/PUT /api/session-sleep-setting),
 * which saves it in <data>/session-sleep.json. The server's sweep reads it every minute.
 */
import { SLEEP_CHOICES } from '../../src/lib/sessionSleepChoices.js';
import { EXIT, errorOf, type AdminClient, type AdminResponse } from './http.js';

export interface SleepIdleDeps {
  client: AdminClient;
  /** What follows `sleep-idle`: [], ['status'], ['off'] or one idle time in minutes, e.g. ['30'] (['0'] is off too). */
  args: string[];
  json: boolean;
  out: (line: string) => void;
}

const ROUTE = '/api/session-sleep-setting';
/** The setting's value for "never". */
const OFF = 0;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

// The idle times are the one list the server's allow-list and the dashboard's menu share, so a value
// this takes is always one the server takes. The usage names all but 0, which it spells `off`.
const MINUTE_CHOICES = SLEEP_CHOICES.filter((minutes) => minutes !== OFF);
const USAGE = `Usage: aasc-server sleep-idle off|<minutes>|status [--json] (<minutes> is one of ${MINUTE_CHOICES.join(', ')})`;

const count = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** "30 minutes", and from an hour up the same in whole hours or days too: "1440 minutes (1 day)". */
function idleTime(minutes: number): string {
  const inMinutes = count(minutes, 'minute');
  if (minutes >= MINUTES_PER_DAY && minutes % MINUTES_PER_DAY === 0) return `${inMinutes} (${count(minutes / MINUTES_PER_DAY, 'day')})`;
  if (minutes >= MINUTES_PER_HOUR && minutes % MINUTES_PER_HOUR === 0) return `${inMinutes} (${count(minutes / MINUTES_PER_HOUR, 'hour')})`;
  return inMinutes;
}

function report(minutes: number, deps: SleepIdleDeps): void {
  if (deps.json) {
    deps.out(JSON.stringify({ idleMinutes: minutes }, null, 2));
    return;
  }
  deps.out(`Sleep idle sessions: ${minutes === OFF ? 'off' : `after ${idleTime(minutes)}`}`);
  deps.out(minutes === OFF
    ? '  A session keeps its CLI running, and the memory it holds, however long it is left idle.'
    : '  A session that has been idle that long has its CLI closed, to free memory. Its card stays, and it resumes when you open it in the dashboard.');
}

/** The idle minutes a 200 answer carries, or null: a refusal, or an answer that is not this setting. */
function settingIn(res: AdminResponse): number | null {
  const minutes: unknown = res.body?.idleMinutes;
  return res.status === 200 && typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 0 ? minutes : null;
}

export async function runSleepIdle(deps: SleepIdleDeps): Promise<number> {
  const [action = 'status', ...extra] = deps.args;
  // Matched as text against the list, so "030", "30.0" and "3e1" are refused, not read as 30.
  const wanted = action === 'off' ? OFF : SLEEP_CHOICES.find((minutes) => String(minutes) === action);
  if (extra.length > 0 || (action !== 'status' && wanted === undefined)) {
    deps.out(USAGE);
    return EXIT.USAGE;
  }

  const res = wanted === undefined
    ? await deps.client.request('GET', ROUTE)
    : await deps.client.request('PUT', ROUTE, { idleMinutes: wanted });
  const minutes = settingIn(res);
  if (minutes === null) {
    deps.out(errorOf(res, wanted === undefined ? 'Could not read the setting' : 'Could not save the setting'));
    return EXIT.FAILED;
  }
  // What the server kept, not what was asked for.
  report(minutes, deps);
  return EXIT.OK;
}
