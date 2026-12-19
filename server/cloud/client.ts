import { NOTES_HTTP_MESSAGES, NOTE_MESSAGES } from '../../src/types/skillNotesSync.js';
import { ResourceErrorDetailsSchema } from '../../src/types/cloudResources.js';
import {
  CloudError,
  type ActiveCloudConnection,
  type CloudBinaryConsumer,
  type CloudClient,
} from './types.js';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
export function normalizeBackendOrigin(input: string): string {
  try {
    const url = new URL(input);
    if (
      /[?#@\\\u0000-\u0020]/u.test(input) ||
      input.trim() !== input ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== '/' && url.pathname !== '') ||
      !['https:', 'http:'].includes(url.protocol) ||
      (url.protocol === 'http:' && !LOOPBACK.has(url.hostname))
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new CloudError(
      'invalid_backend',
      'Backend URL must be an HTTPS origin (HTTP is allowed only on loopback).',
      400,
    );
  }
}
/**
 * Where this Mac may send its device token. Health, device management (pairing,
 * phone pairing codes, revocation), skill notes and push are whole namespaces.
 * Cloud resources and projects are not: only the exact routes their jobs call,
 * each with its one method, and nothing else under /v1/resources or /v1/projects.
 * The other exact route is `PUT /v1/mac-paths/self`: this Mac telling its account where it is on
 * Tailscale (Remote access, AASC-60). The phone's `GET /v1/mac-paths` is the phone's own call, never this Mac's.
 */
const ALLOWED_NAMESPACE = /^\/v1\/(?:health|devices|skill-notes|push)(?:\/[A-Za-z0-9_-]+)*$/;
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const SHA256 = '[0-9a-f]{64}';
const VERSION = '[1-9][0-9]{0,15}';
const exact = (pattern: string) => new RegExp(`^${pattern}$`);
const RESOURCE_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ['GET', exact('/v1/resources')],
  ['GET', exact(`/v1/resources/${UUID}/head`)],
  ['GET', exact(`/v1/resources/${UUID}/versions/${VERSION}`)],
  ['GET', exact(`/v1/resources/${UUID}/versions/${VERSION}/files/${SHA256}`)],
  ['POST', exact('/v1/resources/uploads')],
  ['PUT', exact(`/v1/resources/uploads/${UUID}/files/${SHA256}`)],
  ['POST', exact(`/v1/resources/uploads/${UUID}/commit`)],
  // Oct 23 2026: "Remove from cloud" deletes a resource one exact version at a time.
  ['DELETE', exact(`/v1/resources/${UUID}/versions/${VERSION}`)],
  ['GET', exact('/v1/projects')],
  ['POST', exact('/v1/projects')],
  ['PUT', exact(`/v1/projects/${UUID}`)],
  // AASC-63: "Remove from the cloud list" (a soft delete of the record; no folder is touched).
  ['DELETE', exact(`/v1/projects/${UUID}`)],
  // Oct 29 2026: a saved project's ♥ and tags, kept beside the record, never in it.
  ['GET', exact('/v1/projects/meta')],
  ['POST', exact(`/v1/projects/${UUID}/meta`)],
];
/** The one write this Mac makes about itself: where phones can find it on Tailscale (Remote access). */
const MAC_PATHS_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ['PUT', exact('/v1/mac-paths/self')],
];
/**
 * Plan 17: this Mac redeems a phone's enroll ticket, the one enroll call that is the Mac's. The Mac list and the
 * ticket mint under /v1/enroll are the phone's own calls with its own token, never this Mac's.
 */
const ENROLL_REDEEM_PATH = '/v1/enroll/tickets/redeem';
const ENROLL_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ['POST', exact(ENROLL_REDEEM_PATH)],
];
/**
 * Plan 18: this Mac may read its own account's export. Nothing else under /v1/account: an account
 * is deleted by a Google sign-in in the browser (googleSignIn.ts), never with this Mac's token.
 */
const ACCOUNT_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [['GET', exact('/v1/account/export')]];
/**
 * Plan 18, stage 2 (machines.ts): this computer lists its account's computers, publishes or withdraws its own
 * addresses, asks a ticket for another computer and redeems one that names it. These five and nothing else
 * under /v1/machines.
 */
const MACHINES_REDEEM_PATH = '/v1/machines/tickets/redeem';
const MACHINES_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ['GET', exact('/v1/machines')],
  ['PUT', exact('/v1/machines/self')],
  ['DELETE', exact('/v1/machines/self')],
  ['POST', exact('/v1/machines/tickets')],
  ['POST', exact(MACHINES_REDEEM_PATH)],
];
/**
 * Team accounts (Dec 19 2026, device-parity plan Part E, groups.ts): this computer's account lists and manages its
 * teams, shares this computer with one, asks a member ticket for a team computer and redeems one that names it.
 * Exactly these paths under /v1/groups; ids are UUIDs.
 */
const GROUPS_REDEEM_PATH = '/v1/groups/tickets/redeem';
const GROUPS_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ['GET', exact('/v1/groups')],
  ['POST', exact('/v1/groups')],
  ['GET', exact('/v1/groups/invites')],
  ['POST', exact(`/v1/groups/invites/${UUID}/accept`)],
  ['POST', exact(GROUPS_REDEEM_PATH)],
  ['GET', exact(`/v1/groups/${UUID}`)],
  ['DELETE', exact(`/v1/groups/${UUID}`)],
  ['POST', exact(`/v1/groups/${UUID}/invites`)],
  ['DELETE', exact(`/v1/groups/${UUID}/invites/${UUID}`)],
  ['PUT', exact(`/v1/groups/${UUID}/members/${UUID}`)],
  ['DELETE', exact(`/v1/groups/${UUID}/members/${UUID}`)],
  ['PUT', exact(`/v1/groups/${UUID}/machines/${UUID}`)],
  ['DELETE', exact(`/v1/groups/${UUID}/machines/${UUID}`)],
  ['POST', exact(`/v1/groups/${UUID}/tickets`)],
];
/** Agenda sync (Dec 8 2026, agendaSync.ts): the account's task feed and its batch write, nothing else. */
const AGENDA_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ['GET', exact('/v1/agenda')],
  ['POST', exact('/v1/agenda/batch')],
];
const EXACT_ROUTES = [...RESOURCE_ROUTES, ...MAC_PATHS_ROUTES, ...ENROLL_ROUTES, ...ACCOUNT_ROUTES, ...MACHINES_ROUTES, ...AGENDA_ROUTES, ...GROUPS_ROUTES];
export function allowedCloudRoute(method: string, path: string): boolean {
  const [pathname] = path.split('?');
  return (
    !path.includes('#') &&
    !/[\\\u0000-\u0020]/u.test(path) &&
    (ALLOWED_NAMESPACE.test(pathname) ||
      EXACT_ROUTES.some(([m, route]) => m === method && route.test(pathname))) &&
    !pathname.split('/').some((p) => p === '.' || p === '..')
  );
}
/** Resource and project routes: their own wording for shared codes, larger JSON listings. */
const RESOURCE_PATH = /^\/v1\/(?:resources|projects)(?:[/?]|$)/;
/** Errors the backend's device and push services answer with; nothing else crosses the boundary. */
export const DEVICE_MESSAGES: Record<string, string> = {
  not_found: 'Cloud item was not found.',
  // DELETE /v1/devices/:id for a device that is not on this account (plan 18, Manage devices).
  device_not_found: 'That device isn’t on this AASC Cloud account.',
  pairing_codes_outstanding:
    'Too many unused phone pairing codes. Use one or wait for it to expire.',
  push_collapsed: 'A notification for this event was just sent.',
  push_unconfigured: 'Push notifications are not configured on the backend.',
  export_busy: 'An export is already running. Try again when it has finished.',
};
const DEVICE_STATUSES: Record<string, number> = {
  not_found: 404,
  device_not_found: 404,
  pairing_codes_outstanding: 409,
  push_collapsed: 429,
  push_unconfigured: 503,
  export_busy: 429,
};
/**
 * The redeem route's refusals (plan 17). `phone_revoked` is a 401 about the PHONE: read only on that route, and a
 * known domain answer, so it never reads as this Mac's own token being revoked.
 */
const ENROLL_MESSAGES: Record<string, string> = {
  ticket_invalid: 'The phone’s enroll ticket is not valid for this Mac.',
  ticket_expired: 'The phone’s enroll ticket expired.',
  ticket_used: 'The phone’s enroll ticket was already used.',
  phone_revoked: 'The phone was removed from the AASC Cloud account.',
};
const ENROLL_STATUSES: Record<string, number> = {
  ticket_invalid: 404,
  ticket_expired: 410,
  ticket_used: 409,
  phone_revoked: 401,
};
/**
 * The machine directory's own refusals (plan 18, stage 2); its tickets answer with the enroll codes above.
 * `client_revoked` is a 401 about the CLIENT whose ticket this computer redeems, read on that route only.
 */
const MACHINE_MESSAGES: Record<string, string> = {
  machine_not_found: 'That computer isn’t on this AASC Cloud account.',
  client_revoked: 'That device was removed from the AASC Cloud account.',
};
const MACHINE_STATUSES: Record<string, number> = {
  machine_not_found: 404,
  client_revoked: 401,
};
/** The team service's refusals (Part E). A role too low is a 403, which is never read: it stays `forbidden`. */
const GROUP_MESSAGES: Record<string, string> = {
  group_not_found: 'That team isn’t one of yours.',
  group_limit: 'This team, or your account, is at its limit.',
  invite_not_found: 'That invitation isn’t for this account.',
  invite_expired: 'That invitation has expired. Ask for a new one.',
  member_not_found: 'That person isn’t in the team.',
  already_member: 'That person is already in the team.',
  owner_must_delete: 'The team’s owner can’t leave while others are in it. Delete the team instead.',
  owner_role_fixed: 'The owner’s role can’t change.',
};
const GROUP_STATUSES: Record<string, number> = {
  group_not_found: 404,
  group_limit: 409,
  invite_not_found: 404,
  invite_expired: 410,
  member_not_found: 404,
  already_member: 409,
  owner_must_delete: 409,
  owner_role_fixed: 409,
};
/**
 * The only 401 bodies ever read: on a redeem route, the one code that says the OTHER device (the phone or the
 * client computer whose ticket this is) was revoked. Any other 401, there or elsewhere, is about this Mac's
 * own token and revokes its connection.
 */
const PEER_REVOKED_CODE: Readonly<Record<string, string>> = {
  [ENROLL_REDEEM_PATH]: 'phone_revoked',
  [MACHINES_REDEEM_PATH]: 'client_revoked',
  [GROUPS_REDEEM_PATH]: 'client_revoked',
};
/** Errors the backend's resource and project services answer with. */
const RESOURCE_MESSAGES: Record<string, string> = {
  upload_incomplete: 'Upload is incomplete. Retry or review publication.',
  upload_busy: 'A file upload is in progress.',
  upload_committed: 'The upload was already committed.',
  file_too_large: 'File exceeds its declared size.',
  version_conflict: 'Cloud version changed. Review the latest version.',
  version_in_use: 'This exact version is still referenced.',
  dependency_missing: 'An exact dependency is unavailable.',
  dependency_cycle: 'Dependency cycle is not supported.',
  dependency_version_conflict: 'Dependencies select incompatible exact versions.',
  project_unavailable: 'Save or associate active project metadata first.',
  resource_unavailable: 'A referenced resource version is unavailable.',
  mutation_conflict: 'This mutation identity was already used for different content.',
  not_found: 'Cloud resource was not found.',
  quota_exceeded: 'Cloud storage quota exceeded.',
  upload_expired: 'Upload expired. Review publication again.',
  hash_mismatch: 'Resource file hash did not match.',
  size_mismatch: 'Resource file size did not match.',
  rate_limited: 'Cloud rate limit reached. Retry after the indicated delay.',
  tag_limit: 'A project can have at most 12 tags.',
};
const RESOURCE_STATUSES: Record<string, number> = Object.fromEntries(
  Object.keys(RESOURCE_MESSAGES).map((code) => [
    code,
    code === 'not_found'
      ? 404
      : code === 'rate_limited'
        ? 429
        : code === 'upload_expired'
          ? 410
          : ['quota_exceeded', 'file_too_large'].includes(code)
            ? 413
            : code === 'size_mismatch'
              ? 400
              : 409,
  ]),
);
// Only validated remote domain responses establish reachability. Local validation,
// cancellation, authentication failure and arbitrary errors do not.
const DOMAIN_HTTP_STATUSES: Record<string, number> = {
  invalid_cursor: 400,
  invalid_request: 400,
  batch_too_large: 413,
  rate_limited: 429,
  ...Object.fromEntries(Object.keys(NOTE_MESSAGES).map((code) => [code, 409])),
  ...DEVICE_STATUSES,
  ...ENROLL_STATUSES,
  ...MACHINE_STATUSES,
  ...GROUP_STATUSES,
  ...RESOURCE_STATUSES,
};
/** A known code at its status; hash_mismatch is also a 400 (upload) as well as a 409. */
const knownStatus = (code: string, status: number) =>
  DOMAIN_HTTP_STATUSES[code] === status || (code === 'hash_mismatch' && status === 400);
const DOMAIN_MESSAGES: Record<string, string> = {
  ...NOTES_HTTP_MESSAGES,
  ...NOTE_MESSAGES,
  ...DEVICE_MESSAGES,
  ...ENROLL_MESSAGES,
  ...MACHINE_MESSAGES,
  ...GROUP_MESSAGES,
};
const RESOURCE_DOMAIN_MESSAGES: Record<string, string> = {
  ...NOTES_HTTP_MESSAGES,
  ...NOTE_MESSAGES,
  ...RESOURCE_MESSAGES,
};
/** Statuses whose small JSON body may carry one of the known codes above. */
const READ_STATUSES = new Set([400, 404, 409, 410, 413, 429, 503]);
const JSON_LIMIT = 1024 * 1024;
const RESOURCE_JSON_LIMIT = 8 * 1024 * 1024;
const ERROR_LIMIT = 8192;
export interface CloudTransport {
  send<T>(
    origin: string,
    method: string,
    path: string,
    body?: unknown,
    token?: string,
    signal?: AbortSignal,
    consume?: CloudBinaryConsumer,
    /** For one long read (the account export); every other request keeps the transport's own limit. */
    timeoutMs?: number,
  ): Promise<T>;
  abort(): void;
}
async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Buffer | null> {
  const reader = body?.getReader();
  if (!reader) return null;
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > limit) return null;
      chunks.push(Buffer.from(part.value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}
/**
 * A known domain error, or null. Backend messages never cross the boundary; the
 * only details that do are validated resource conflict details.
 */
async function domainError(response: Response, path: string): Promise<CloudError | null> {
  const bytes = await readCapped(response.body, ERROR_LIMIT);
  if (!bytes) return null;
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  const envelope = value as { success?: unknown; error?: { code?: unknown; details?: unknown } };
  const code = envelope?.success === false ? envelope.error?.code : undefined;
  const resourcePath = RESOURCE_PATH.test(path);
  const messages = resourcePath ? RESOURCE_DOMAIN_MESSAGES : DOMAIN_MESSAGES;
  if (
    typeof code !== 'string' ||
    !Object.hasOwn(messages, code) ||
    !knownStatus(code, response.status)
  )
    return null;
  const parsed = resourcePath
    ? ResourceErrorDetailsSchema.safeParse(envelope.error?.details)
    : null;
  const details =
    parsed?.success &&
    ((code === 'version_conflict' && 'headVersion' in parsed.data) ||
      (code === 'version_in_use' && 'references' in parsed.data))
      ? parsed.data
      : undefined;
  const retry = response.headers.get('retry-after');
  const retryAfterMs =
    response.status === 429 && retry && /^\d{1,4}$/.test(retry) && Number(retry) <= 3600
      ? Math.max(1, Number(retry)) * 1000
      : undefined;
  return new CloudError(code, messages[code], response.status, details, retryAfterMs);
}
export function createCloudTransport(options: {
  timeoutMs?: number;
  fetch?: typeof fetch;
}): CloudTransport {
  const controllers = new Set<AbortController>();
  return {
    abort() {
      for (const c of controllers) c.abort();
    },
    async send<T>(
      origin: string,
      method: string,
      path: string,
      body?: unknown,
      token?: string,
      signal?: AbortSignal,
      consume?: CloudBinaryConsumer,
      timeoutMs?: number,
    ): Promise<T> {
      if (
        !allowedCloudRoute(method, path) ||
        !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)
      )
        throw new CloudError('invalid_path', 'Cloud route is not allowed.', 400);
      const controller = new AbortController();
      controllers.add(controller);
      const cancel = () => controller.abort();
      if (signal?.aborted) controller.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      const timer = setTimeout(cancel, timeoutMs ?? options.timeoutMs ?? 15_000);
      timer.unref?.();
      try {
        const response = await (options.fetch ?? fetch)(new URL(path, origin), {
          method,
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body !== undefined
              ? {
                  'Content-Type': Buffer.isBuffer(body)
                    ? 'application/octet-stream'
                    : 'application/json',
                }
              : {}),
          },
          // A Buffer is a resource file upload, sent as its exact bytes.
          ...(body !== undefined
            ? { body: Buffer.isBuffer(body) ? (body as unknown as BodyInit) : JSON.stringify(body) }
            : {}),
        });
        if (controller.signal.aborted) {
          await response.body?.cancel();
          throw new CloudError('cancelled', 'Cloud request cancelled or timed out.');
        }
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          throw new CloudError(
            'redirect_refused',
            'Cloud redirect refused. Use the final backend origin.',
          );
        }
        if (!response.ok) {
          // A 401 body is read on a redeem route only: there it may say the phone or client was revoked.
          const peerRevoked =
            response.status === 401 && Object.hasOwn(PEER_REVOKED_CODE, path) ? PEER_REVOKED_CODE[path] : null;
          if (READ_STATUSES.has(response.status) || peerRevoked) {
            const known = await domainError(response, path);
            if (known && (response.status !== 401 || known.code === peerRevoked)) throw known;
          } else await response.body?.cancel();
          if (response.status === 401)
            throw new CloudError(
              'revoked',
              'Cloud authentication is no longer valid. Reconnect this device.',
              401,
            );
          if (response.status === 403)
            throw new CloudError(
              'forbidden',
              'This device does not have permission for this cloud action.',
              403,
            );
          if (
            (response.status === 409 || response.status === 410) &&
            path.startsWith('/v1/devices/pair')
          )
            throw new CloudError(
              'pairing_invalid',
              'Pairing code is consumed or expired. Create a new code.',
              400,
            );
          throw new CloudError(
            'backend_error',
            'Cloud request failed. Check the backend and try again.',
          );
        }
        if (consume) {
          if (!response.body) throw new CloudError('invalid_response', 'Missing cloud file body.');
          await consume(response.body);
          return undefined as T;
        }
        // JSON is capped independently of the local parser and remote headers.
        const bytes = await readCapped(
          response.body,
          RESOURCE_PATH.test(path) ? RESOURCE_JSON_LIMIT : JSON_LIMIT,
        );
        if (!bytes) throw new CloudError('invalid_response', 'Cloud returned an invalid response.');
        const result = JSON.parse(bytes.toString('utf8')) as {
          success?: unknown;
          data?: T;
        };
        if (result.success !== true || !('data' in result))
          throw new CloudError('invalid_response', 'Cloud returned an invalid response.');
        if (controller.signal.aborted)
          throw new CloudError('cancelled', 'Cloud request cancelled or timed out.');
        return result.data as T;
      } catch (error) {
        if (error instanceof CloudError) throw error;
        throw new CloudError(
          controller.signal.aborted ? 'cancelled' : 'offline',
          controller.signal.aborted
            ? 'Cloud request cancelled or timed out.'
            : 'Cloud is offline. Check the connection and try again.',
        );
      } finally {
        clearTimeout(timer);
        controllers.delete(controller);
        signal?.removeEventListener('abort', cancel);
      }
    },
  };
}
export function createCloudClient(deps: {
  active(): ActiveCloudConnection | null;
  revision(): number;
  transport: CloudTransport;
  outcome(active: ActiveCloudConnection, error: CloudError | null): void;
}): CloudClient {
  async function run<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    consume?: CloudBinaryConsumer,
    timeoutMs?: number,
  ): Promise<T> {
    const revision = deps.revision(),
      active = deps.active();
    if (!active) throw new CloudError('disconnected', 'Cloud is disconnected.', 409);
    try {
      const data = await deps.transport.send<T>(
        active.connection.backendOrigin,
        method,
        path,
        body,
        active.token,
        signal,
        consume,
        timeoutMs,
      );
      if (deps.revision() !== revision || deps.active() !== active)
        throw new CloudError('connection_changed', 'Cloud connection changed. Review again.', 409);
      deps.outcome(active, null);
      return data;
    } catch (error) {
      const safe =
        error instanceof CloudError ? error : new CloudError('offline', 'Cloud request failed.');
      if (deps.revision() === revision) deps.outcome(active, safe);
      throw safe;
    }
  }
  return {
    request: run,
    stream: (path, consume, signal, timeoutMs) => run<void>('GET', path, undefined, signal, consume, timeoutMs),
  };
}
export function isReachableCloudError(error: CloudError): boolean {
  return (
    (error.code === 'forbidden' && error.status === 403) ||
    (Object.hasOwn(DOMAIN_HTTP_STATUSES, error.code) && knownStatus(error.code, error.status))
  );
}
