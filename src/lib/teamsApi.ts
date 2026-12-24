// teamsApi.ts — the dashboard's calls for teams (Dec 19 2026, device-parity plan Part E; "group" in code, "Team" in
// the UI): the account's teams through this Mac's cloud connection (/api/resources/cloud/groups,
// server/cloud/groupsRouter.ts), and what each team may reach on THIS computer (/api/group-grants,
// server/groups/groupGrantsRouter.ts). Both answer 404 on every device but the Mac that runs AASC.
import { z } from 'zod';

const Role = z.enum(['owner', 'admin', 'member']);
export type TeamRole = z.infer<typeof Role>;

const TeamSummarySchema = z.object({
  id: z.string(), name: z.string(), role: Role, memberCount: z.number(), machineCount: z.number(),
});
export type TeamSummary = z.infer<typeof TeamSummarySchema>;

const InviteSchema = z.object({
  inviteId: z.string(), groupId: z.string(), groupName: z.string(), invitedBy: z.string().nullable(), expiresAt: z.string(),
});
export type TeamInvite = z.infer<typeof InviteSchema>;

const OverviewSchema = z.object({ groups: z.array(TeamSummarySchema), invites: z.array(InviteSchema), deviceId: z.string() });
export type TeamsOverview = z.infer<typeof OverviewSchema>;

const DetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: Role,
  you: z.string().optional(),
  members: z.array(z.object({ ownerId: z.string(), email: z.string().nullable(), role: Role, joinedAt: z.string() })),
  invites: z.array(z.object({ inviteId: z.string(), email: z.string(), expiresAt: z.string() })),
  machines: z.array(z.object({
    deviceId: z.string(), name: z.string(), platform: z.string().nullable(), ownerEmail: z.string().nullable(),
    connectable: z.boolean(), mine: z.boolean(),
  })),
  deviceId: z.string(),
  sharedHere: z.boolean(),
});
export type TeamDetail = z.infer<typeof DetailSchema>;

export const TEAM_LEVELS = ['view', 'operate', 'manage'] as const;
export type TeamLevel = (typeof TEAM_LEVELS)[number];
export type TeamScope =
  | { kind: 'computer' }
  | { kind: 'room'; roomId: string }
  | { kind: 'project'; path: string }
  | { kind: 'session'; sessionId: string };
export interface TeamGrant {
  groupId: string;
  scope: TeamScope;
  level: TeamLevel;
  files: 'none' | 'read' | 'write';
  canStart: boolean;
}
const ScopeSchema: z.ZodType<TeamScope> = z.union([
  z.object({ kind: z.literal('computer') }),
  z.object({ kind: z.literal('room'), roomId: z.string() }),
  z.object({ kind: z.literal('project'), path: z.string() }),
  z.object({ kind: z.literal('session'), sessionId: z.string() }),
]);
const GrantsSchema = z.object({
  grants: z.array(z.object({
    groupId: z.string(), scope: ScopeSchema, level: z.enum(TEAM_LEVELS), files: z.enum(['none', 'read', 'write']), canStart: z.boolean(),
  })),
});

export class TeamsApiError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

async function call<T>(url: string, method: string, schema: z.ZodType<T> | null, body?: unknown): Promise<T> {
  const write = method !== 'GET';
  const response = await fetch(url, {
    method,
    ...(write ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) } : {}),
  });
  let envelope: { success?: unknown; data?: unknown; error?: unknown };
  try {
    envelope = await response.json();
  } catch {
    throw new TeamsApiError('unavailable', response.status === 404 ? 'Teams are set up on the Mac that runs AASC.' : 'Teams didn’t answer.');
  }
  if (!response.ok || envelope.success !== true) {
    const error = envelope.error as { code?: unknown; message?: unknown } | string | undefined;
    const code = typeof error === 'object' && typeof error?.code === 'string' ? error.code : 'teams_failed';
    const message = typeof error === 'string' ? error
      : typeof error?.message === 'string' ? error.message : 'That didn’t work. Try again.';
    throw new TeamsApiError(code, message);
  }
  if (!schema) return undefined as T;
  const parsed = schema.safeParse(envelope.data);
  if (!parsed.success) throw new TeamsApiError('invalid_response', 'Teams answered in a way this version doesn’t understand.');
  return parsed.data;
}

const TEAMS = '/api/resources/cloud/groups';
const enc = encodeURIComponent;

export const teamsApi = {
  overview: () => call(TEAMS, 'GET', OverviewSchema),
  create: (name: string) => call(TEAMS, 'POST', TeamSummarySchema, { name }),
  accept: (inviteId: string) => call(`${TEAMS}/invites/${enc(inviteId)}/accept`, 'POST', null),
  get: (id: string) => call(`${TEAMS}/${enc(id)}`, 'GET', DetailSchema),
  remove: (id: string) => call(`${TEAMS}/${enc(id)}`, 'DELETE', null),
  invite: (id: string, email: string) => call(`${TEAMS}/${enc(id)}/invites`, 'POST', null, { email }),
  withdraw: (id: string, inviteId: string) => call(`${TEAMS}/${enc(id)}/invites/${enc(inviteId)}`, 'DELETE', null),
  setRole: (id: string, ownerId: string, role: 'admin' | 'member') => call(`${TEAMS}/${enc(id)}/members/${enc(ownerId)}`, 'PUT', null, { role }),
  removeMember: (id: string, ownerId: string) => call(`${TEAMS}/${enc(id)}/members/${enc(ownerId)}`, 'DELETE', null),
  leave: (id: string) => call(`${TEAMS}/${enc(id)}/leave`, 'POST', null),
  share: (id: string, shared: boolean) => call(`${TEAMS}/${enc(id)}/share`, 'PUT', null, { shared }),
  grants: async (): Promise<TeamGrant[]> => (await call('/api/group-grants', 'GET', GrantsSchema)).grants,
  putGrant: async (grant: TeamGrant): Promise<TeamGrant[]> => (await call('/api/group-grants', 'PUT', GrantsSchema, grant)).grants,
  removeGrant: (groupId: string, scope: TeamScope) => call('/api/group-grants', 'DELETE', null, { groupId, scope }),
  setPrivate: (sessionId: string, value: boolean) => call(`/api/sessions-private/${enc(sessionId)}`, 'POST', null, { private: value }),
};

/** How a grant's scope reads in a list. */
export function scopeLabel(scope: TeamScope, names: { room?: (id: string) => string | null; session?: (id: string) => string | null } = {}): string {
  switch (scope.kind) {
    case 'computer': return 'Whole computer';
    case 'room': return `Room · ${names.room?.(scope.roomId) ?? 'a room no longer here'}`;
    case 'project': return `Folder · ${scope.path}`;
    case 'session': return `Session · ${names.session?.(scope.sessionId) ?? 'an ended session'}`;
  }
}

export const LEVEL_LABEL: Record<TeamLevel, string> = { view: 'See', operate: 'Operate', manage: 'Manage' };
export type TeamFiles = TeamGrant['files'];
export const FILES_LABEL: Record<TeamFiles, string> = { none: 'No files', read: 'Read files', write: 'Edit files' };

/** A grant's row words after its scope: "Operate · Edit files · Can start". */
export function grantSummary(g: Pick<TeamGrant, 'level' | 'files' | 'canStart'>): string {
  return [LEVEL_LABEL[g.level], ...(g.files !== 'none' ? [FILES_LABEL[g.files]] : []), ...(g.canStart ? ['Can start'] : [])].join(' · ');
}
