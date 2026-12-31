import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readRemotePairingLink } from './pairingLinkRules.js';
import type { RemoteResult, XClaudeView } from '../../src/types/electron.js';

const base = 'https://xclaude.dev/api/desktop/';
const authorization =
  'https://xclaude.dev/account?view=desktop&redirect_url=%2Faccount%3Fview%3Ddesktop';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
/** How long XClaude must go on refusing before it is believed: it answers a fault of its own the same way. */
const refusedForMs = 2 * 60_000;
const revokeThere = 'Signed out locally. Revoke the device in your XClaude account.';
type Device = { id: string; key: string; code?: string; expiresAt?: number };
interface Options {
  file: string;
  available: () => boolean;
  encrypt: (s: string) => Buffer;
  decrypt: (b: Buffer) => string;
  fetch: typeof fetch;
  launch: (url: string) => Promise<void>;
  label: string;
  open: (id: string, link: string) => Promise<boolean>;
  close: (id: string) => Promise<void>;
}

export function deviceProof(d: Device, path: string, orderId?: string, now = Date.now()) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const input =
    encode({ alg: 'ES256', typ: 'JWT' }) +
    '.' +
    encode({ sub: d.id, aud: base + path, iat, exp: iat + 45, jti: randomUUID(), orderId });
  return (
    input +
    '.' +
    sign('sha256', Buffer.from(input), { key: d.key, dsaEncoding: 'ieee-p1363' }).toString(
      'base64url',
    )
  );
}

// Only the main process holds the signing key, pairing link and workspace cookies.
// No XClaude-issued credential is added to the standalone list of computers.
export function xclaudeDesktop(o: Options) {
  const opened = new Map<string, string>();
  let busy = false;
  // XClaude's clock minus this computer's, once a refusal showed they differ.
  let ahead = 0;
  // When XClaude began refusing this key, or null. The key stays on disk: only a new sign-in replaces it.
  let refusedAt: number | null = null;
  const fail = (error: string): RemoteResult<XClaudeView> => ({ ok: false, error });
  const ok = (data: XClaudeView): RemoteResult<XClaudeView> => ({ ok: true, data });
  function save(d: Device) {
    const tmp = o.file + '.' + randomUUID();
    try {
      writeFileSync(tmp, o.encrypt(JSON.stringify(d)), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, o.file);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  async function closeAll() {
    await Promise.all([...opened.values()].map((id) => o.close(id)));
    opened.clear();
  }
  async function clear() {
    await closeAll();
    rmSync(o.file, { force: true });
    refusedAt = null;
  }
  /** The saved sign-in; 'unreadable' when it is damaged or this computer's keychain no longer opens it. */
  function load(): Device | null | 'unreadable' {
    if (!existsSync(o.file)) return null;
    try {
      const d = JSON.parse(o.decrypt(readFileSync(o.file)));
      return typeof d?.id === 'string' && typeof d.key === 'string' ? d : 'unreadable';
    } catch {
      return 'unreadable';
    }
  }
  /** Start over with a new key, shown to XClaude under a code the person types there. */
  async function start() {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const r = await post('start', {
      publicKey: keys.publicKey.export({ format: 'jwk' }),
      name: o.label.slice(0, 64),
    });
    if (!r.ok) return fail('Unable to start XClaude sign-in.');
    const data = await r.json();
    if (
      !uuid.test(data.deviceId) ||
      !/^[A-Z2-9]{8}$/.test(data.code) ||
      data.verificationUri !== authorization ||
      !Number.isSafeInteger(data.expiresAt)
    )
      return fail('Invalid device authorization.');
    save({
      id: data.deviceId,
      key: keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      code: data.code,
      expiresAt: data.expiresAt,
    });
    refusedAt = null;
    await closeAll();
    await o.launch(authorization);
    return ok({ state: 'pending', code: data.code });
  }
  async function post(path: string, payload: unknown) {
    return o.fetch(base + path, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }
  /**
   * A signed request. XClaude answers a key it no longer accepts, a clock more than a few seconds out and a fault of
   * its own all alike (403 desktop_unauthorized), so a refusal is tried once more by XClaude's own clock before it
   * counts. A 403 from anything else, such as a filter in front of the site, is no refusal.
   */
  async function signed(d: Device, path: string, order?: string) {
    const ask = async () => {
      const r = await post(path, { proof: deviceProof(d, path, order, Date.now() + ahead) });
      const data = await r.json().catch(() => null);
      return { r, data, denied: r.status === 403 && data?.error === 'desktop_unauthorized' };
    };
    const first = await ask();
    if (!first.denied) return first;
    const theirs = Date.parse(first.r.headers.get('date') ?? '');
    // The header has whole seconds, so a difference under two is no difference.
    if (Number.isFinite(theirs))
      ahead = Math.abs(theirs - Date.now()) < 2000 ? 0 : theirs - Date.now();
    return ask();
  }
  return async function handle(
    action: unknown,
    order?: unknown,
  ): Promise<RemoteResult<XClaudeView>> {
    if (busy) return fail('Please wait for the current request.');
    busy = true;
    try {
      if (!['status', 'login', 'connect', 'logout'].includes(String(action)))
        return fail('Unknown action.');
      if (!o.available()) return fail('Secure system storage is required for XClaude.');
      const device = load();
      if (device === 'unreadable') {
        if (action === 'login') return await start();
        if (action === 'logout') await clear();
        return ok({
          state: 'out',
          warning:
            action === 'logout'
              ? revokeThere
              : 'This computer can’t open its saved XClaude sign-in. Sign in again.',
        });
      }
      if (action === 'logout') {
        let revoked = false;
        try {
          revoked = !device || (await signed(device, 'logout')).r.ok;
        } catch {
          revoked = false;
        } finally {
          await clear();
        }
        return ok({
          state: 'out',
          warning: revoked ? undefined : revokeThere,
        });
      }
      if (!device) {
        return action === 'login' ? await start() : ok({ state: 'out' });
      }
      const connecting = action === 'connect';
      if (connecting && (typeof order !== 'string' || !uuid.test(order)))
        return fail('Select a workspace.');
      const path = connecting ? 'connect' : 'workspaces';
      const { r, data, denied } = await signed(
        device,
        path,
        connecting ? String(order) : undefined,
      );
      if (denied && !connecting) {
        if (device.code) {
          // Until the code runs out it may just have been approved. After that it never was a sign-in.
          if (Date.now() + ahead < (device.expiresAt ?? 0))
            return fail('XClaude refused this computer just now. Trying again.');
          await clear();
          return ok({ state: 'out', warning: 'That code expired. Sign in again.' });
        }
        // Pressed by hand, so the saved sign-in has had its try: a new one replaces it.
        if (action === 'login') return await start();
        refusedAt ??= Date.now();
        if (Date.now() - refusedAt < refusedForMs)
          return fail('XClaude refused this computer just now. Trying again.');
        await closeAll();
        return ok({
          state: 'out',
          warning: 'XClaude no longer accepts this computer. Sign in again.',
        });
      }
      if (!r.ok)
        return fail(
          r.status === 409
            ? 'This VPS needs a compatible XClaude server update.'
            : 'XClaude access unavailable. Refresh your workspaces.',
        );
      if (r.status === 202 && device.code && !connecting)
        return ok({ state: 'pending', code: device.code });
      if (!data) return fail('XClaude sent an unexpected answer. Try again.');
      if (!connecting) refusedAt = null;
      if (connecting) {
        const link = data.pairing?.link;
        const read = typeof link === 'string' && readRemotePairingLink(link);
        if (
          !read ||
          !read.ok ||
          !read.link.httpsOrigin ||
          !['xclaude.dev', 'aasc.work'].some(
            (domain) =>
              read.link.httpsOrigin ===
              'https://order-' + String(order).replaceAll('-', '') + '.' + domain,
          ) ||
          data.pairing.kind !== 'desktop' ||
          data.pairing.state !== 'active' ||
          !Number.isSafeInteger(data.pairing.expiresAt) ||
          data.pairing.expiresAt <= Date.now() + ahead
        )
          return fail('Invalid workspace authorization.');
        const id = opened.get(String(order)) ?? 'xc-' + randomUUID();
        opened.set(String(order), id);
        if (!(await o.open(id, link)))
          return fail('Could not sign in to the VPS. Please reconnect.');
        return ok({ state: 'opened' });
      }
      if (
        !Array.isArray(data.workspaces) ||
        !data.workspaces.every(
          (v: { id: string; name: string }) => uuid.test(v.id) && typeof v.name === 'string',
        )
      )
        return fail('Invalid workspace list.');
      if (device.code) save({ id: device.id, key: device.key });
      for (const [orderId, id] of opened)
        if (!data.workspaces.some((w: { id: string }) => w.id === orderId)) {
          await o.close(id);
          opened.delete(orderId);
        }
      return ok({
        state: 'ready',
        workspaces: data.workspaces.map(({ id, name }: { id: string; name: string }) => ({
          id,
          name,
        })),
      });
    } catch {
      return fail('Could not reach XClaude or unlock secure storage. Try again.');
    } finally {
      busy = false;
    }
  };
}
