// phoneFullSettings.ts — the Mac's own settings and its central sessions, for a phone with Full control (Dec 24 2026).
//
// Rows of the Full-control table (phoneFullRoutes.ts), one by one. Left out on purpose, so they stay on the Mac:
// sharing (which sessions phones see), secret files, the password, API keys (`voiceCheck`), hooks, and a central's
// "Always allow" (a phone takes one back here; phoneConfirmRoutes.ts answers a request's card). A session's reach can only be
// narrowed (mcp/settingRoutes.ts).

import type { Request } from 'express';
import type { Session } from '../../src/types/session.js';
import { bodyOf, one, route, segment, type FullRoute, type FullRouteDeps } from './fullRoute.js';

/** What a settings request changes, as `name: value`; only short plain values, so never a key or a whole table. */
function changed(req: Request): string {
  return Object.entries(bodyOf(req))
    .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
    .map(([k, v]) => `${k}: ${String(v).slice(0, 40)}`).join(', ').slice(0, 200);
}

const voiceCheck = (req: Request): string | null =>
  ('apiKey' in bodyOf(req) || 'geminiApiKey' in bodyOf(req) ? 'API keys are set on the Mac' : null);

const setting = (path: string, action: string, more: Partial<FullRoute> = {}): FullRoute[] => [
  route('GET', path),
  route('PUT|POST', path, { action, detail: changed, ...more }),
];

/** Is this card a central's? A plain session's own tools seat (`self`) isn't one. */
export const isCentralCard = (s: Pick<Session, 'central'> | null | undefined): boolean => !!s?.central && s.central.kind !== 'self';

const isCentral = (_req: Request, path: string, deps: FullRouteDeps): boolean => deps.isCentral?.(segment(path, 2)) ?? false;

export const SETTINGS_FULL_ROUTES: readonly FullRoute[] = [
  ...setting('/config/keep-awake', 'Changed keep awake'),
  ...setting('/session-sleep-setting', 'Changed when idle sessions sleep'),
  ...setting('/cli-update-restart-setting', 'Changed restart after an update'),
  route('PUT', '/alert-levels', { action: 'Changed the alert levels' }),
  ...setting('/voice/settings', 'Changed voice call settings', { check: voiceCheck }),
  ...setting('/central-sessions-setting', 'Changed central sessions'),
  ...setting('/every-session-setting', 'Changed which sessions a session reaches'),
  route('GET', '/mcp/(?:centrals|grants)'),
  route('DELETE', '/mcp/grants', { action: 'Took back an “Always allow”', detail: (req) => one(bodyOf(req).tool) }),
  route('POST', '/mcp/builtin/(?:global|agenda|cleanup)/start', { action: 'Started a central session', detail: (_req, path) => segment(path, 3) }),
  route('POST', '/mcp/builtin/global/another', { action: 'Started a central session', detail: () => 'global' }),
  // A shared central's Stop is the normal phone rule; this adds one that isn't shared.
  route('POST', '/sessions/:id/kill', { when: isCentral, action: 'Stopped a central session', detail: (_req, path) => segment(path, 2), extra: true }),
];
