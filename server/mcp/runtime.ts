// runtime.ts — the process-wide settings of the central-session MCP server (server/mcp/).
//
// Two things the rest of the folder needs and none of them owns: the port /mcp is served on (a launch
// line names it, and only the code that starts the server knows it), and the off switch.
//
// The switch is OFF by default (Oct 28 2026, by request: every central and the /mcp runtime cost memory
// and timers most people never use). Settings → CENTRAL turns it on; that choice is saved in its own
// small file beside server-config.json (`central-sessions.json`, written atomically) and applies the
// next time AASC starts, because /mcp and its runtime are built once at startup (index.ts).

import { realpathSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import { join, dirname, sep } from 'path';
import { fileURLToPath } from 'url';
import log from '../logger.js';
import { config } from '../serverConfig.js';
import { EVERY_SESSION_REACHES, type BuiltinSeatId, type EverySessionReach } from '../../src/types/central.js';
import { normalizeFolder } from './paths.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let mcpPort: number | null = null;

/** Is this a TCP port: a whole number from 1 to 65535? */
export function isTcpPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

/**
 * Record the port the server listens on, for launch lines (launch.ts) to name. Called once by the
 * code that starts the server. Throws `RangeError` for a value that is not a TCP port: a wrong one
 * would not fail here but in every central's launch, silently, so it is refused where it is set.
 */
export function setMcpPort(port: number): void {
  if (!isTcpPort(port)) throw new RangeError(`Not a TCP port: ${String(port)}`);
  mcpPort = port;
}

/**
 * A port the way `server.listen()` reads one: a number as it is, a string that is not blank through
 * `Number()` (net's `validatePort` takes `+port`: '3333' and ' 3333 ' are port 3333). Anything else is
 * no port.
 */
function listenPort(port: unknown): number {
  if (typeof port === 'number') return port;
  if (typeof port === 'string' && port.trim() !== '') return Number(port);
  return Number.NaN;
}

/**
 * What server startup calls with the port it is about to listen on (a config value can be a string).
 * Records it when it is a TCP port and answers true. Anything else is not recorded and never throws: the
 * server starts all the same, a warning says why, and centrals are left unwired (a launch with no port
 * names no /mcp, and the central it minted is revoked at once). Answers whether the port was recorded.
 */
export function recordMcpPort(port: unknown): boolean {
  const value = listenPort(port);
  if (!isTcpPort(value)) {
    log.warn(
      'mcp',
      `Central sessions are left unwired: the server port ${String(port).slice(0, 40)} is not a TCP port`,
    );
    return false;
  }
  setMcpPort(value);
  return true;
}

/** The port set by `setMcpPort`, or null while the server has not said what it listens on. */
export function getMcpPort(): number | null {
  return mcpPort;
}

/** The folder a built-in session starts in: its own, so no project's instructions reach it. */
export function builtinSeatFolder(seat: BuiltinSeatId): string {
  return join(process.env.APP_USER_DATA ?? join(__dirname, '..', '..', 'data'), 'builtin', seat);
}

const realOr = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** Is this the Agenda session's folder, or in it? Every launch there is limited (launch.ts), a fork or a resume too. */
export function isAgendaFolder(folder: string | null | undefined): boolean {
  if (!folder) return false;
  const root = normalizeFolder(builtinSeatFolder('agenda'));
  const at = normalizeFolder(folder);
  const within = (a: string, b: string): boolean => a === b || a.startsWith(b + sep);
  return within(at, root) || within(realOr(at), realOr(root));
}

function settingFile(): string {
  if (process.env.AASC_CENTRAL_SESSIONS_FILE) return process.env.AASC_CENTRAL_SESSIONS_FILE;
  return process.env.APP_USER_DATA
    ? join(process.env.APP_USER_DATA, 'central-sessions.json')
    : join(__dirname, '..', '..', 'data', 'central-sessions.json');
}

/** The Settings choice this process started with: read once, so a later save waits for a restart. */
let bootChoice: boolean | null | undefined;
/** The choice saved since start (null: none saved this run). */
let savedChoice: boolean | null = null;

function readSavedChoice(): boolean | null {
  try {
    const value = (JSON.parse(readFileSync(settingFile(), 'utf8')) as { enabled?: unknown }).enabled;
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

function startChoice(): boolean | null {
  if (bootChoice === undefined) bootChoice = readSavedChoice();
  return bootChoice;
}

/**
 * With no choice made: `mcp.enabled` in `server-config.json` when it says, else on (Dec 4 2026; off by
 * default from Oct 28 2026), except in the Lite desktop app, whose Settings has no ADVANCED tab to turn it
 * off (electron/main.ts sets AASC_DESKTOP_EDITION).
 */
export function centralSessionsDefault(env: NodeJS.ProcessEnv = process.env): boolean {
  if (typeof config.mcp?.enabled === 'boolean') return config.mcp.enabled;
  return env.AASC_DESKTOP_EDITION !== 'lite';
}

/** Is the central-session feature on in this run? The Settings choice AASC started with, else the default. */
export function isMcpEnabled(): boolean {
  return startChoice() ?? centralSessionsDefault();
}

/** For Settings: on in this run, and on after the next start (they differ until a restart). */
export function centralSessionsSetting(): { enabled: boolean; nextStart: boolean } {
  const enabled = isMcpEnabled();
  return { enabled, nextStart: savedChoice ?? enabled };
}

interface SettingFile {
  enabled?: boolean;
  everySession?: boolean;
  everySessionReach?: EverySessionReach;
  /** "Allow without asking" (Dec 28 2026, freehand.ts). */
  allowWithoutAsking?: boolean;
}

const isReach = (v: unknown): v is EverySessionReach => EVERY_SESSION_REACHES.some((r) => r === v);

/** The setting file's fields as saved (unknown or broken: none; a reach this build does not know is the narrowest). */
function readSettingFile(): SettingFile {
  try {
    const raw = JSON.parse(readFileSync(settingFile(), 'utf8')) as Record<string, unknown>;
    return {
      ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
      ...(typeof raw.everySession === 'boolean' ? { everySession: raw.everySession } : {}),
      ...(typeof raw.allowWithoutAsking === 'boolean' ? { allowWithoutAsking: raw.allowWithoutAsking } : {}),
      ...(raw.everySessionReach === undefined ? {} : { everySessionReach: isReach(raw.everySessionReach) ? raw.everySessionReach : 'self' }),
    };
  } catch {
    return {};
  }
}

/** Write one field, keeping the others (temp file, then rename). */
function writeSettingField<K extends keyof SettingFile>(field: K, value: SettingFile[K]): void {
  const file = settingFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...readSettingFile(), [field]: value })}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/** Save the Settings choice (temp file, then rename). It applies the next time AASC starts. */
export function setCentralSessionsEnabled(on: boolean): void {
  startChoice(); // pin this run's choice before the file changes under it
  writeSettingField('enabled', on);
  savedChoice = on;
}

/**
 * "Give every session AASC tools" (Dec 10 2026): each plain local session gets a `self` seat (launch.ts
 * `selfWiringFor`). Needs central sessions on in this run. Read at each launch, so a change applies to the next
 * session started or restarted, with no AASC restart. Unset: `mcp.everySession` in server-config.json, else on.
 */
export function isEverySessionEnabled(): boolean {
  if (!isMcpEnabled()) return false;
  return readSettingFile().everySession ?? (typeof config.mcp?.everySession === 'boolean' ? config.mcp.everySession : true);
}

/** For Settings: the switch as it stands (it applies at once, so there is no "after the next start"). */
export function everySessionSetting(): { enabled: boolean; reach: EverySessionReach; allowWithoutAsking: boolean } {
  const allowWithoutAsking = allowWithoutAskingNow();
  // The switch reaches every session; the reach chosen before it comes back when it goes off.
  return { enabled: isEverySessionEnabled(), reach: allowWithoutAsking ? 'all' : savedReach(), allowWithoutAsking };
}

/**
 * "Allow without asking" (freehand.ts): off unless the person turned it on, and off while central sessions are. Read at
 * each call. A file that cannot be read is off.
 */
export function allowWithoutAskingNow(): boolean {
  return isMcpEnabled() && readSettingFile().allowWithoutAsking === true;
}

/** Save the switch; the next call of any session or central reads it. */
export function setAllowWithoutAsking(on: boolean): void {
  writeSettingField('allowWithoutAsking', on);
}

/** How far each session's tools reach, as saved; its project when nothing was. */
const savedReach = (): EverySessionReach => readSettingFile().everySessionReach ?? 'project';

/** The reach a call is held to now (selfReach.ts): with the switch off, a session that still has tools reaches itself only. */
export function selfReachNow(): EverySessionReach {
  if (!isEverySessionEnabled()) return 'self';
  return allowWithoutAskingNow() ? 'all' : savedReach();
}

/** Save the reach; the next call of any session reads it. */
export function setEverySessionReach(reach: EverySessionReach): void {
  writeSettingField('everySessionReach', reach);
}

/** Save the switch; the next launch reads it. */
export function setEverySessionEnabled(on: boolean): void {
  writeSettingField('everySession', on);
}

/** @internal — test only: forget both choices, so the next read goes to the file. */
export function __resetCentralSessionsForTest(): void {
  bootChoice = undefined;
  savedChoice = null;
}

/** @internal — test only: forget the port, as a server that has not started would. */
export function __resetMcpPortForTest(): void {
  mcpPort = null;
}
