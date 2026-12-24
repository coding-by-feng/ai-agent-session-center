/**
 * groups.ts — this computer's calls to the AASC backend's team service (Dec 19 2026, device-parity plan Part E;
 * "group" in code and API, "Team" in the UI), through the server-owned cloud connection:
 *
 *   GET    /v1/groups                          this account's teams
 *   POST   /v1/groups                          make one (this account owns it)
 *   GET    /v1/groups/invites                  invitations addressed to this account's verified emails
 *   POST   /v1/groups/invites/:id/accept       join
 *   GET    /v1/groups/:id                      members, open invitations (admins), shared computers
 *   DELETE /v1/groups/:id                      delete it (owner)
 *   POST   /v1/groups/:id/invites              invite by email (admins)
 *   DELETE /v1/groups/:id/invites/:inviteId    withdraw an invitation (admins)
 *   PUT    /v1/groups/:id/members/:ownerId     admin or member (owner)
 *   DELETE /v1/groups/:id/members/:ownerId     remove someone, or leave
 *   PUT    /v1/groups/:id/machines/:deviceId   share THIS computer with the team
 *   DELETE /v1/groups/:id/machines/:deviceId   stop sharing it
 *   POST   /v1/groups/:id/tickets              a 60 s ticket to another member's shared computer
 *   POST   /v1/groups/tickets/redeem           redeem a member's ticket that names this computer
 *
 * The cloud knows who is in a team; what a member may reach here is this computer's grants (server/groups/), which
 * never leave it. Every input is checked before anything is sent; every answer is checked and rebuilt from the
 * fields this build knows (contract v1 is additive), and the backend's own words never cross the boundary.
 */
import { z } from 'zod';
import { CloudError, type CloudClient } from './types.js';
import { FINGERPRINT_RE } from '../lanTls.js';
import { MACHINE_KEY_RE, MACHINE_TICKET_RE, MachineRedeemError, type MachineRedeemReason, type RedeemedMachineTicket } from './machines.js';

const Uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const Role = z.enum(['owner', 'admin', 'member']);
const Email = z.string().min(3).max(320);
// Like the backend's device-name rule: no control, line-separator or bidi characters, which could hide or reorder a
// name where teams are listed.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
export const GroupNameSchema = z.string().trim().min(1).max(80).refine((n) => !UNPRINTABLE.test(n));

const GroupSummarySchema = z.object({
  id: Uuid, name: z.string().max(80), role: Role,
  memberCount: z.number().int().nonnegative(), machineCount: z.number().int().nonnegative(),
});
export type GroupSummary = z.infer<typeof GroupSummarySchema>;

const PathsSchema = z.object({
  lan: z.string().max(64).nullable(), tailnet: z.string().max(64).nullable(), public: z.string().max(64).nullable(),
  port: z.number().int().min(1).max(65_535), updatedAt: z.iso.datetime(),
  // The computer's TLS pin (machines.ts), once the backend carries it; one of the wrong shape reads as absent.
  fp: z.string().regex(FINGERPRINT_RE).nullable().optional().catch(undefined),
});
const GroupDetailSchema = z.object({
  id: Uuid,
  name: z.string().max(80),
  role: Role,
  /** This account's own member id (backend groups service, Dec 20 2026); absent from an earlier backend. */
  you: Uuid.optional(),
  members: z.array(z.object({ ownerId: Uuid, email: Email.nullable(), role: Role, joinedAt: z.string().max(40) })).max(50),
  invites: z.array(z.object({ inviteId: Uuid, email: Email, expiresAt: z.iso.datetime() })).max(20),
  machines: z.array(z.object({
    deviceId: Uuid, name: z.string().max(256), platform: z.string().max(32).nullable(), ownerId: Uuid,
    ownerEmail: Email.nullable(), sharedAt: z.string().max(40), connectable: z.boolean(), mine: z.boolean(),
    paths: PathsSchema.nullable(),
  })).max(20),
});
export type GroupDetail = z.infer<typeof GroupDetailSchema>;

const InviteSchema = z.object({
  inviteId: Uuid, groupId: Uuid, groupName: z.string().max(80), invitedBy: Email.nullable(), expiresAt: z.iso.datetime(),
});
export type GroupInvite = z.infer<typeof InviteSchema>;

const TicketSchema = z.object({
  ticket: z.string().regex(MACHINE_TICKET_RE), sealSecret: z.string().regex(MACHINE_TICKET_RE), expiresAt: z.iso.datetime(),
});

const RedeemedSchema = z.object({
  relation: z.literal('group'),
  groupId: Uuid,
  groupName: z.string().max(80),
  memberOwnerId: Uuid,
  email: Email.nullable(),
  clientDeviceId: Uuid,
  clientName: z.string().max(256),
  clientKind: z.enum(['server', 'phone']).nullable(),
  clientKeyHash: z.string().regex(/^[0-9a-f]{64}$/),
  sealSecret: z.string().regex(MACHINE_TICKET_RE),
});
/** A member's ticket, redeemed: who asked (as a computer would), and the team it came through. */
export type RedeemedGroupTicket = RedeemedMachineTicket & { team: { groupId: string; groupName: string; memberOwnerId: string } };

const invalidResponse = () => new CloudError('invalid_response', 'Cloud returned an invalid answer about your teams.');
const invalidInput = () => new CloudError('invalid_input', 'Invalid team request.', 400);

/** A sign-in from before the backend gave computers the team scopes (sign in again), or a backend without teams. */
function teamError(error: unknown): unknown {
  if (!(error instanceof CloudError)) return error;
  if (error.code === 'forbidden' && error.status === 403)
    return new CloudError('forbidden', 'Your role in this team can’t do that, or this computer needs to sign in to AASC Cloud again.', 403);
  if (error.code === 'not_found' && error.status === 404)
    return new CloudError('unsupported', 'This AASC Cloud backend doesn’t have teams yet.', 404);
  return error;
}

async function call(client: CloudClient, method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
  try {
    // Writes always carry a JSON body: the backend refuses a POST or PUT without one (415).
    return await client.request<unknown>(method, path, method === 'POST' || method === 'PUT' ? (body ?? {}) : undefined, signal);
  } catch (error) {
    throw teamError(error);
  }
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const out = schema.safeParse(data);
  if (!out.success) throw invalidResponse();
  return out.data;
}

const id = (value: string): string => {
  if (!Uuid.safeParse(value).success) throw invalidInput();
  return value;
};

export const listGroups = async (client: CloudClient, signal?: AbortSignal): Promise<GroupSummary[]> =>
  parse(z.object({ groups: z.array(GroupSummarySchema).max(10) }), await call(client, 'GET', '/v1/groups', undefined, signal)).groups;

export async function createGroup(client: CloudClient, name: string): Promise<GroupSummary> {
  const parsed = GroupNameSchema.safeParse(name);
  if (!parsed.success) throw invalidInput();
  return parse(GroupSummarySchema, await call(client, 'POST', '/v1/groups', { name: parsed.data }));
}

export const getGroup = async (client: CloudClient, groupId: string, signal?: AbortSignal): Promise<GroupDetail> =>
  parse(GroupDetailSchema, await call(client, 'GET', `/v1/groups/${id(groupId)}`, undefined, signal));

export const listInvites = async (client: CloudClient): Promise<GroupInvite[]> =>
  parse(z.object({ invites: z.array(InviteSchema).max(50) }), await call(client, 'GET', '/v1/groups/invites')).invites;

export async function acceptInvite(client: CloudClient, inviteId: string): Promise<{ groupId: string }> {
  return parse(z.object({ groupId: Uuid }), await call(client, 'POST', `/v1/groups/invites/${id(inviteId)}/accept`));
}

export async function inviteMember(client: CloudClient, groupId: string, email: string): Promise<{ inviteId: string; expiresAt: string }> {
  const parsed = z.email().max(320).safeParse(email.trim());
  if (!parsed.success) throw invalidInput();
  return parse(z.object({ inviteId: Uuid, expiresAt: z.iso.datetime() }),
    await call(client, 'POST', `/v1/groups/${id(groupId)}/invites`, { email: parsed.data }));
}

export async function withdrawInvite(client: CloudClient, groupId: string, inviteId: string): Promise<void> {
  await call(client, 'DELETE', `/v1/groups/${id(groupId)}/invites/${id(inviteId)}`);
}

export async function setMemberRole(client: CloudClient, groupId: string, ownerId: string, role: 'admin' | 'member'): Promise<void> {
  if (role !== 'admin' && role !== 'member') throw invalidInput();
  await call(client, 'PUT', `/v1/groups/${id(groupId)}/members/${id(ownerId)}`, { role });
}

/** Remove someone, or leave when `ownerId` is this account. */
export async function removeMember(client: CloudClient, groupId: string, ownerId: string): Promise<void> {
  await call(client, 'DELETE', `/v1/groups/${id(groupId)}/members/${id(ownerId)}`);
}

export async function deleteGroup(client: CloudClient, groupId: string): Promise<void> {
  await call(client, 'DELETE', `/v1/groups/${id(groupId)}`);
}

export async function setMachineShared(client: CloudClient, groupId: string, deviceId: string, shared: boolean): Promise<void> {
  await call(client, shared ? 'PUT' : 'DELETE', `/v1/groups/${id(groupId)}/machines/${id(deviceId)}`);
}

export async function requestGroupTicket(
  client: CloudClient, groupId: string, input: { machineId: string; clientKey: string },
): Promise<z.infer<typeof TicketSchema>> {
  if (!MACHINE_KEY_RE.test(input.clientKey)) throw invalidInput();
  return parse(TicketSchema, await call(client, 'POST', `/v1/groups/${id(groupId)}/tickets`,
    { machineId: id(input.machineId), clientKey: input.clientKey }));
}

const REDEEM_REASON_BY_CODE: Readonly<Record<string, MachineRedeemReason>> = {
  ticket_invalid: 'invalid', ticket_expired: 'expired', ticket_used: 'used', client_revoked: 'client-revoked',
};

/**
 * Redeem a member's ticket that names this computer. Throws MachineRedeemError with the machines reasons; an answer
 * that isn't a team member's (`relation` other than `group`) is `cloud-failed`, never a paired computer.
 */
export async function redeemGroupTicket(client: CloudClient, ticket: string): Promise<RedeemedGroupTicket> {
  if (!MACHINE_TICKET_RE.test(ticket)) throw new MachineRedeemError('invalid');
  let data: unknown;
  try {
    data = await client.request<unknown>('POST', '/v1/groups/tickets/redeem', { ticket });
  } catch (error) {
    const known = error instanceof CloudError && Object.hasOwn(REDEEM_REASON_BY_CODE, error.code) ? REDEEM_REASON_BY_CODE[error.code] : null;
    throw new MachineRedeemError(known ?? 'cloud-failed');
  }
  const parsed = RedeemedSchema.safeParse(data);
  if (!parsed.success) throw new MachineRedeemError('cloud-failed');
  const r = parsed.data;
  return {
    clientDeviceId: r.clientDeviceId, clientName: r.clientName, clientKind: r.clientKind, email: r.email,
    clientKeyHash: r.clientKeyHash, sealSecret: r.sealSecret,
    team: { groupId: r.groupId, groupName: r.groupName, memberOwnerId: r.memberOwnerId },
  };
}
