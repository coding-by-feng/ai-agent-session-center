/**
 * macSettings — the Mac's own settings as the phone's More → Your Mac pages read and change them (Dec 24 2026).
 * Each route answers this Mac or a phone with Full control (server/mobile/phoneFullSettings.ts).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CentralSummary, BuiltinSeatId, EverySessionReach } from '@/types/central';
import { parseAlertConfig, type AlertConfig } from '@/lib/attention';
import { parseCentralRows } from '@/stores/mcpStore';

export class MacSettingError extends Error {}

/** The answer, or an error whose words can be shown: the Mac's own when it gave some. */
export async function macRequest(method: string, url: string, body?: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new MacSettingError('Couldn’t reach your Mac. Try again.');
  }
  const answer = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (res.ok && answer) return answer;
  if (res.status === 404) throw new MacSettingError('Your Mac doesn’t have this. Update AASC there.');
  throw new MacSettingError(typeof answer?.error === 'string' && res.status < 500 ? answer.error : 'That didn’t work. Try again.');
}

export interface MacSettingSpec<T> {
  url: string;
  method: 'PUT' | 'POST';
  /** Null when the answer isn't one. */
  read(answer: Record<string, unknown>): T | null;
}

type KeepAwake = 'off' | 'busy' | 'always';
const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => all.find((x) => x === v) ?? null;

export const KEEP_AWAKE: MacSettingSpec<{ mode: KeepAwake }> = {
  url: '/api/config/keep-awake', method: 'POST',
  read: (a) => { const mode = oneOf(['off', 'busy', 'always'] as const, (a.data as { mode?: unknown } | undefined)?.mode); return mode && { mode }; },
};
export const SESSION_SLEEP: MacSettingSpec<{ idleMinutes: number }> = {
  url: '/api/session-sleep-setting', method: 'PUT',
  read: (a) => (typeof a.idleMinutes === 'number' ? { idleMinutes: a.idleMinutes } : null),
};
export const UPDATE_RESTART: MacSettingSpec<{ enabled: boolean }> = {
  url: '/api/cli-update-restart-setting', method: 'PUT',
  read: (a) => (typeof a.enabled === 'boolean' ? { enabled: a.enabled } : null),
};
export const ALERT_TABLE: MacSettingSpec<AlertConfig> = {
  url: '/api/alert-levels', method: 'PUT', read: (a) => parseAlertConfig(a.config),
};

export interface CallSettings {
  configured: boolean;
  dictationConfigured: boolean;
  voice: string;
  language: 'auto' | 'en' | 'zh';
  vocabularyFromPrompts: boolean;
}
export const CALL_SETTINGS: MacSettingSpec<CallSettings> = {
  url: '/api/voice/settings', method: 'PUT',
  read: (a) => {
    const d = a.data as Record<string, unknown> | undefined;
    return typeof d?.voice === 'string' ? {
      configured: d.configured === true, dictationConfigured: d.dictationConfigured === true, voice: d.voice,
      language: oneOf(['auto', 'en', 'zh'] as const, d.language) ?? 'auto', vocabularyFromPrompts: d.vocabularyFromPrompts !== false,
    } : null;
  },
};
/** `enabled` is this run; `nextStart` what the next start of AASC does. */
export const CENTRALS_ON: MacSettingSpec<{ enabled: boolean; nextStart: boolean }> = {
  url: '/api/central-sessions-setting', method: 'PUT',
  read: (a) => (typeof a.enabled === 'boolean' ? { enabled: a.enabled, nextStart: a.nextStart === true } : null),
};
/** `allowWithoutAsking`: null from a Mac older than Dec 28 2026. A phone may turn it off, never on. */
export const EVERY_SESSION: MacSettingSpec<{ enabled: boolean; reach: EverySessionReach | null; allowWithoutAsking: boolean | null }> = {
  url: '/api/every-session-setting', method: 'PUT',
  read: (a) => (typeof a.enabled === 'boolean' ? { enabled: a.enabled, reach: oneOf(['self', 'project', 'all'] as const, a.reach),
    allowWithoutAsking: typeof a.allowWithoutAsking === 'boolean' ? a.allowWithoutAsking : null } : null),
};

/** One setting: read when the page opens, shown at once when changed, put back when the Mac refuses. */
export function useMacSetting<T extends object>(spec: MacSettingSpec<T>, onError: (message: string) => void) {
  const [value, setValue] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const saving = useRef(0);
  useEffect(() => {
    let live = true;
    macRequest('GET', spec.url).then((a) => {
      const read = spec.read(a);
      if (!live) return;
      if (read) setValue(read); else setFailed(true);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [spec]);
  const save = useCallback(async (patch: Partial<T>, body: object = patch) => {
    const mine = ++saving.current;
    const before = value;
    setValue((v) => (v ? { ...v, ...patch } : v));
    try {
      const read = spec.read(await macRequest(spec.method, spec.url, body));
      if (read && mine === saving.current) setValue(read);
    } catch (e) {
      if (mine === saving.current) setValue(before);
      onError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
    }
  }, [spec, value, onError]);
  return { value, failed, save };
}

// ── Central sessions ─────────────────────────────────────────────────────────

export type CentralCli = CentralSummary['cli'];

export interface CentralGrant {
  centralId: string;
  tool: string;
  centralName: string | null;
}

export async function readCentrals(): Promise<CentralSummary[]> {
  return parseCentralRows((await macRequest('GET', '/api/mcp/centrals')).centrals) ?? [];
}

export async function readGrants(): Promise<CentralGrant[]> {
  const { grants } = await macRequest('GET', '/api/mcp/grants');
  return (Array.isArray(grants) ? grants as Record<string, unknown>[] : [])
    .filter((g) => typeof g?.centralId === 'string' && typeof g.tool === 'string')
    .map((g) => ({ centralId: g.centralId as string, tool: g.tool as string, centralName: typeof g.centralName === 'string' ? g.centralName : null }));
}

export const removeGrant = (g: CentralGrant) => macRequest('DELETE', '/api/mcp/grants', { centralId: g.centralId, tool: g.tool });

/** Starts it and answers its session. `another`: one more Global beside the running one. */
export async function startCentral(seat: BuiltinSeatId, cli: CentralCli, another: boolean): Promise<string | null> {
  const answer = another
    ? await macRequest('POST', '/api/mcp/builtin/global/another', { another: true, cli })
    : await macRequest('POST', `/api/mcp/builtin/${seat}/start`, { start: true, cli });
  return typeof answer.sessionId === 'string' ? answer.sessionId : null;
}

export async function stopCentral(sessionId: string): Promise<void> {
  try {
    await macRequest('POST', `/api/sessions/${encodeURIComponent(sessionId)}/kill`, { confirm: true });
  } catch (e) {
    if (e instanceof Error && ['no_safe_target', 'changed'].includes(e.message)) throw new MacSettingError('It can’t be stopped from here. Stop it on your Mac.');
    throw e;
  }
}
