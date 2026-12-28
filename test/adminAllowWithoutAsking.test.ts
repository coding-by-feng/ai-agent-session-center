// test/adminAllowWithoutAsking.test.ts — `aasc-server allow-without-asking on|off|status`: a headless box's switch.
import { describe, it, expect, vi } from 'vitest';
import { ADMIN_COMMANDS } from '../bin/cliPlan.js';
import { runAllowWithoutAsking } from '../cli/server/allowWithoutAsking.js';
import { EXIT, type AdminClient, type AdminResponse } from '../cli/server/http.js';

const run = async (args: string[], answer: AdminResponse, json = false) => {
  const lines: string[] = [];
  const request = vi.fn(async () => answer);
  const code = await runAllowWithoutAsking({ client: { request } as unknown as AdminClient, args, json, out: (l) => lines.push(l) });
  return { code, text: lines.join('\n'), request };
};
const is = (on: boolean): AdminResponse => ({ status: 200, body: { ok: true, allowWithoutAsking: on } });

describe('aasc-server allow-without-asking', () => {
  it('is a command of the server CLI', () => expect(ADMIN_COMMANDS).toContain('allow-without-asking'));

  it('reports it, and as JSON', async () => {
    const plain = await run([], is(false));
    expect(plain.code).toBe(EXIT.OK);
    expect(plain.text).toMatch(/Allow without asking: off/);
    expect(plain.request).toHaveBeenCalledWith('GET', '/api/every-session-setting');
    expect(JSON.parse((await run(['status'], is(true), true)).text)).toEqual({ allowWithoutAsking: true });
  });

  it('turns it on and off', async () => {
    const on = await run(['on'], is(true));
    expect(on.code).toBe(EXIT.OK);
    expect(on.request).toHaveBeenCalledWith('PUT', '/api/every-session-setting', { allowWithoutAsking: true });
    expect(on.text).toMatch(/kill any session/);
    expect(on.text).toMatch(/Restart the sessions/);
    const off = await run(['off'], is(false));
    expect(off.request).toHaveBeenCalledWith('PUT', '/api/every-session-setting', { allowWithoutAsking: false });
    expect(off.text).toMatch(/: off/);
  });

  it('never says on when central sessions are off there, and passes a refusal or bad argument on', async () => {
    expect(await run(['on'], is(false))).toMatchObject({ code: EXIT.FAILED });
    expect((await run(['on'], { status: 500, body: { error: 'Could not save the setting' } })).text).toMatch(/Could not save/);
    const bad = await run(['maybe'], is(false));
    expect(bad.code).toBe(EXIT.USAGE);
    expect(bad.request).not.toHaveBeenCalled();
  });
});
