// fullRoute.ts — what one row of the Full-control table is (phoneFullRoutes.ts), and the helpers its rows use.

import type { Request } from 'express';

export interface FullRouteDeps {
  home?: string;
  sharedProjectPaths(): string[];
  isOpsTerminal(terminalId: string): boolean;
  /** What runs in front in a terminal (sshManager getForegroundProcess); omitted: unknown. */
  foregroundProcess?(terminalId: string): string | null;
  enabledClis?(): readonly string[];
  /** May a phone attach to this tmux session of this Mac (phoneTmux.ts)? Omitted: none. */
  mayAttachTmux?(name: string): boolean;
  /** Is this session a central's card? Omitted: none is. */
  isCentral?(sessionId: string): boolean;
}

export interface FullRoute {
  method: RegExp;
  path: RegExp;
  /** Only this kind of request to the route needs Full control; any other falls to the normal phone rule. */
  when?(req: Request, path: string, deps: FullRouteDeps): boolean;
  /** Full control only adds to this route: while it isn't open, the normal phone rule answers as ever. */
  extra?: true;
  /** Why it is refused even with Full control; null when it may go on to the route's own checks. */
  check?(req: Request, path: string, deps: FullRouteDeps): string | null;
  /** Rewrites the request into what the route takes; runs after `check`, once Full control is open. */
  prepare?(req: Request): void;
  /** What the Mac's list says once it is done, in plain words. Absent: reading, or a step of something listed. */
  action?: string;
  /** What it was about: a path, a session. Never file contents, keystrokes or a password. */
  detail?(req: Request, path: string): string;
}

export const one = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');
export const bodyOf = (req: Request): Record<string, unknown> =>
  (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {});
export const segment = (path: string, n: number): string => {
  try { return decodeURIComponent(path.split('/')[n] ?? ''); } catch { return ''; }
};
export const sessionOf = (_req: Request, path: string): string => segment(path, 2);

export function route(method: string, path: string, more: Omit<FullRoute, 'method' | 'path'> = {}): FullRoute {
  return { method: new RegExp(`^(?:${method})$`), path: new RegExp(`^${path.replace(/:id\b/g, '[^/]+')}/?$`), ...more };
}
