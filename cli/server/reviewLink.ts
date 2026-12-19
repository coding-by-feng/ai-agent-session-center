/**
 * `aasc-server review-link [create|list|revoke] …` (Dec 19 2026): a pairing link for a computer that approves itself
 * and works for days, so a reviewer nobody is watching for (App Review) can pair a Full Client with this box. It
 * calls POST/GET/DELETE /api/mobile/pairing/review-links with the owner token (server/mobile/reviewLinks.ts).
 *
 *   review-link create [--days N] [--uses N] [--label TEXT] [--lan] [--tailscale] [--public]
 *   review-link list
 *   review-link revoke <ref>     also revokes every computer that paired with it
 *
 * The link is printed once: it is a credential until it expires or is revoked.
 */
import { EXIT, errorOf, safeText, type AdminClient } from './http.js';

export interface ReviewLinkDeps {
  client: AdminClient;
  args: string[];
  /** --lan / --tailscale / --public, parsed by the CLI; empty lets the server name all three. */
  include: string[];
  json: boolean;
  out: (line: string) => void;
  now: () => number;
}

const USAGE = [
  'Usage: aasc-server review-link create [--days N] [--uses N] [--label TEXT] [--lan] [--tailscale] [--public]',
  '       aasc-server review-link list [--json]',
  '       aasc-server review-link revoke <ref>',
].join('\n');

interface LinkRow {
  codeRef: string;
  label: string;
  expiresAt: number;
  usesLeft: number;
  pairedDevices: number;
}

type CreateBody = { days: number; uses: number; label?: string; include?: string[] };

/** Parse `create`'s flags; a string is the usage error. */
export function parseCreate(args: string[], include: string[] = []): CreateBody | string {
  const body: CreateBody = { days: 14, uses: 5 };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--days' || arg === '--uses') {
      const n = Number(args[++i]);
      if (!Number.isInteger(n) || n < 1) return `${arg} needs a whole number`;
      body[arg === '--days' ? 'days' : 'uses'] = n;
    } else if (arg === '--label') {
      const label = args[++i];
      if (!label) return '--label needs a value';
      body.label = label;
    } else return `Unknown option ${safeText(arg)}`;
  }
  if (include.length > 0) body.include = [...new Set(include)];
  return body;
}

const when = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

export async function runReviewLink(deps: ReviewLinkDeps): Promise<number> {
  const { client, out } = deps;
  const [action = 'list', ...rest] = deps.args;

  if (action === 'create') {
    const body = parseCreate(rest, deps.include);
    if (typeof body === 'string') {
      out(body);
      out(USAGE);
      return EXIT.USAGE;
    }
    const res = await client.request('POST', '/api/mobile/pairing/review-links', body);
    if (res.status !== 200) {
      out(errorOf(res, 'Could not make a review link'));
      return EXIT.FAILED;
    }
    const data = res.body?.data as LinkRow & { link: string };
    if (deps.json) {
      out(JSON.stringify(data, null, 2));
      return EXIT.OK;
    }
    out(`Review link "${safeText(data.label)}": ${data.usesLeft} computer(s), until ${when(data.expiresAt)}`);
    out('');
    out(`  ${safeText(data.link)}`);
    out('');
    out('A computer that pastes this link is approved at once: no Allow. Anyone holding it gets this box\'s shared');
    out(`sessions and terminals. Revoke it with: aasc-server review-link revoke ${data.codeRef}`);
    return EXIT.OK;
  }

  if (action === 'list') {
    if (rest.length > 0) {
      out(USAGE);
      return EXIT.USAGE;
    }
    const res = await client.request('GET', '/api/mobile/pairing/review-links');
    if (res.status !== 200) {
      out(errorOf(res, 'Could not list review links'));
      return EXIT.FAILED;
    }
    const links = (res.body?.data?.links ?? []) as LinkRow[];
    if (deps.json) {
      out(JSON.stringify({ links }, null, 2));
      return EXIT.OK;
    }
    if (links.length === 0) {
      out('No review links.');
      return EXIT.OK;
    }
    for (const l of links) {
      const state = l.expiresAt <= deps.now() ? 'expired' : l.usesLeft === 0 ? 'used up' : `${l.usesLeft} use(s) left, until ${when(l.expiresAt)}`;
      out(`${l.codeRef}  ${safeText(l.label)}  ${state}  · ${l.pairedDevices} computer(s) paired`);
    }
    return EXIT.OK;
  }

  if (action === 'revoke') {
    const [ref, ...extra] = rest;
    if (!ref || extra.length > 0 || !/^[0-9a-f]{32}$/.test(ref)) {
      out(USAGE);
      return EXIT.USAGE;
    }
    const res = await client.request('DELETE', `/api/mobile/pairing/review-links/${ref}`);
    if (res.status !== 200) {
      out(errorOf(res, 'Could not revoke the review link'));
      return EXIT.FAILED;
    }
    out(`Review link revoked; ${Number(res.body?.data?.revokedDevices ?? 0)} computer(s) removed.`);
    return EXIT.OK;
  }

  out(USAGE);
  return EXIT.USAGE;
}
