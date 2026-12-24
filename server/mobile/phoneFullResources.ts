// phoneFullResources.ts — RESOURCES, teams and moving a project, for a phone with Full control (Dec 24 2026).
//
// Rows of the Full-control table (phoneFullRoutes.ts). Named one by one: what the Resources router gains later is a
// 404 for a phone until it is listed here. Left out on purpose, so they stay on the Mac: the Mac's cloud sign-in
// (connect, google, disconnect, revoke, account, machines, remote-access), inviting people to a team, removing them,
// sharing the Mac with one, answering another computer's request to send a project here, and a project's bytes.

import type { Request } from 'express';
import { basename } from 'node:path';
import { bodyOf, one, route, segment, type FullRoute } from './fullRoute.js';

const R = '/resources';
const CLOUD = `${R}/cloud`;
const SYNC = `${R}/sync`;
const MOVE = '/project-transfer';

/** A name or id the request itself gives, for the Mac's list. */
const named = (...fields: string[]) => (req: Request): string => {
  const body = bodyOf(req);
  return fields.map((f) => one(body[f])).filter(Boolean).join(' ').slice(0, 200);
};
const at = (n: number) => (_req: Request, path: string): string => segment(path, n);

function startDetail(req: Request): string {
  const { mode, destination } = bodyOf(req);
  return `${mode === 'move' ? 'move' : 'copy'} to ${one(destination)}`;
}

export const RESOURCE_FULL_ROUTES: readonly FullRoute[] = [
  // The Library.
  route('GET', `${R}(?:/usage|/item/:id(?:/file|/compare)?)?`),
  route('POST', `${R}/scan`),
  route('POST', `${R}/item/:id/uninstall`, { action: 'Uninstalled a resource', detail: at(3) }),
  route('POST', `${R}/trash/:id/restore`, { action: 'Restored a resource', detail: at(3) }),
  route('POST', '/skill-notes/ops', { action: 'Changed a skill’s note', detail: named('agent', 'name') }),
  // Saving to and installing from the account the Mac is signed in to.
  route('GET', `${CLOUD}/(?:status|defaults|sync-status|resources|jobs/:id)`),
  route('POST', `${CLOUD}/recheck`),
  route('POST', `${CLOUD}/(?:publish-plans|install-plans)`),
  route('POST', `${CLOUD}/not-secret`, { action: 'Marked a line as not a secret' }),
  route('POST', `${CLOUD}/publish-plans/:id/run`, { action: 'Saved resources to the cloud' }),
  route('POST', `${CLOUD}/install-plans/:id/run`, { action: 'Installed resources from the cloud' }),
  route('POST', `${CLOUD}/sync-now`, { action: 'Synced resources' }),
  route('POST', `${CLOUD}/sync-control`, { action: 'Changed what syncs' }),
  route('POST', `${CLOUD}/jobs/:id/(?:cancel|retry)`),
  route('POST', `${CLOUD}/installs/:id/restore`, { action: 'Undid an install' }),
  // Projects.
  route('GET', `${CLOUD}/projects(?:/(?:github-accounts|candidates|folders|meta|:id|:id/local))?`),
  route('POST', `${CLOUD}/projects`, { action: 'Saved a project to the cloud', detail: named('name') }),
  route('PUT', `${CLOUD}/projects/:id`, { action: 'Changed a saved project', detail: named('name') }),
  route('POST', `${CLOUD}/projects/:id/(?:check|meta)`),
  route('POST', `${CLOUD}/projects/:id/associate`, { action: 'Linked a project to a folder', detail: named('path') }),
  route('POST', `${CLOUD}/projects/:id/get`, { action: 'Cloned a project', detail: named('directoryName') }),
  route('POST', `${CLOUD}/projects/:id/remove`, { action: 'Removed a saved project from the cloud', detail: at(4) }),
  route('POST', `${CLOUD}/projects/:id/push`, { action: 'Pushed a project', detail: at(4) }),
  route('POST', `${CLOUD}/projects/:id/pull`, { action: 'Pulled a project', detail: at(4) }),
  route('PUT', `${CLOUD}/projects/:id/account`, { action: 'Changed a project’s GitHub account', detail: at(4) }),
  route('POST', `${CLOUD}/projects/jobs/:id/(?:resources-plan|retry-resources)`),
  // Teams: make one, join one, leave one.
  route('GET', `${CLOUD}/groups(?:/:id)?`),
  route('POST', `${CLOUD}/groups`, { action: 'Created a team', detail: named('name') }),
  route('POST', `${CLOUD}/groups/invites/:id/accept`, { action: 'Joined a team', detail: at(5) }),
  route('POST', `${CLOUD}/groups/:id/leave`, { action: 'Left a team', detail: at(4) }),
  // Keeping a folder the same on a server.
  route('GET', `${SYNC}(?:/(?:devices/:id/browse|pulls/:id|runs/:id|runs/:id/entries|runs/:id/entries/:id/diff))?`),
  route('POST', `${SYNC}/devices`, { action: 'Added a server', detail: named('name', 'host') }),
  route('POST', `${SYNC}/devices/:id/remove`, { action: 'Removed a server', detail: at(4) }),
  route('POST', `${SYNC}/devices/:id/pulls`),
  route('POST', `${SYNC}/pulls/:id/start`, { action: 'Copied folders from a server', detail: at(4) }),
  route('POST', `${SYNC}/pulls/:id/undo`, { action: 'Undid a copy from a server', detail: at(4) }),
  route('POST', `${SYNC}/links`, { action: 'Linked a folder to a server', detail: named('name', 'remoteRoot') }),
  route('POST', `${SYNC}/links/:id/update`, { action: 'Changed a folder’s sync', detail: at(4) }),
  route('POST', `${SYNC}/links/:id/remove`, { action: 'Stopped syncing a folder', detail: at(4) }),
  route('POST', `${SYNC}/(?:links/:id/compare|pulls/:id/cancel|runs/:id/decisions|runs/:id/cancel)`),
  route('POST', `${SYNC}/runs/:id/run`, { action: 'Synced a folder with a server', detail: at(4) }),
  route('POST', `${SYNC}/runs/:id/undo`, { action: 'Undid a folder sync', detail: at(4) }),
  // Copying or moving a project to another computer: the desktop app's window does it.
  route('POST', `${MOVE}/plan`, { action: 'Measured a project to send', detail: (req) => basename(one(bodyOf(req).root)) }),
  route('DELETE', `${MOVE}/plan/:id`),
  route('GET', `${MOVE}/(?:moved|window/computers|window/transfers/:id)`),
  route('POST', `${MOVE}/window/transfers`, { action: 'Sent a project to another computer', detail: startDetail }),
  route('POST', `${MOVE}/window/transfers/:id/cancel`),
];
