// test/adminCentralGrants.test.ts — `aasc-server central-grants [list|remove <centralId> <tool>]` (Dec 4 2026): a
// headless server's way to see and take back the "Always allow" grants (server/mcp/grants.ts).
import { describe, it, expect, vi } from 'vitest';
import { runCentralGrants } from '../cli/server/centralGrants.js';
import { EXIT, type AdminClient, type AdminResponse } from '../cli/server/http.js';

const run = async (args: string[], responses: Record<string, AdminResponse>, json = false) => {
  const lines: string[] = [];
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const client: AdminClient = {
    request: vi.fn(async (method, path, body) => {
      calls.push({ method, path, body });
      return responses[`${method} ${path}`] ?? { status: 404, body: {} };
    }),
  };
  const code = await runCentralGrants({ client, args, json, out: (l) => lines.push(l) });
  return { code, lines, calls };
};

const grant = { centralId: 'c-1', tool: 'session_close', centralName: 'Global', grantedAt: 1 };

describe('aasc-server central-grants', () => {
  it('lists the grants, and says when there are none', async () => {
    const some = await run([], { 'GET /api/mcp/grants': { status: 200, body: { ok: true, grants: [grant] } } });
    expect(some.code).toBe(EXIT.OK);
    expect(some.lines.join('\n')).toMatch(/Global {2}c-1 {2}session_close/);
    const none = await run(['list'], { 'GET /api/mcp/grants': { status: 200, body: { ok: true, grants: [] } } });
    expect(none.lines.join('\n')).toMatch(/every confirmation asks/);
  });

  it('removes one with DELETE', async () => {
    const r = await run(['remove', 'c-1', 'session_close'], { 'DELETE /api/mcp/grants': { status: 200, body: { ok: true, removed: true } } });
    expect(r.code).toBe(EXIT.OK);
    expect(r.calls).toEqual([{ method: 'DELETE', path: '/api/mcp/grants', body: { centralId: 'c-1', tool: 'session_close' } }]);
  });

  it('says central sessions are off on a 404, and prints usage for bad arguments', async () => {
    expect((await run([], {})).lines.join('\n')).toMatch(/Central sessions are off/);
    expect((await run(['remove', 'c-1'], {})).code).toBe(EXIT.USAGE);
  });
});
