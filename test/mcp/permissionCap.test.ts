// test/mcp/permissionCap.test.ts — permission-mode names and ranks, and the caller's own mode (server/mcp/permissionCap.ts).
// Since Dec 24 2026 nothing here refuses a mode (the cap of Ruling P4-5 was removed at the person's request): the
// caller's mode only picks the DEFAULT of a session it opens without naming one.
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/types/session.js';
import * as permissionCap from '../../server/mcp/permissionCap.js';
import { capOf, centralCap, MODE_RANK } from '../../server/mcp/permissionCap.js';
import type { CentralRecord } from '../../server/mcp/types.js';
import { makeCentral, makeCtx, makeSession } from './toolHarness.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

const cardOf = (central: CentralRecord, permissionMode: string | null): Session =>
  makeSession('card-1', {
    terminalId: central.terminalId,
    permissionMode,
    central: { centralId: central.centralId, kind: central.kind, scopeRef: central.scopeRef },
  });

const TURN = { sandbox: 'workspace-write', approval: 'on-request', network: false, extraRoots: false, reviewer: 'user' } as const;

describe('no cap', () => {
  it('the module refuses nothing: the cap’s checks and the relaunch-mode reader are gone', () => {
    const exported = Object.keys(permissionCap);
    for (const gone of ['assertWithinCap', 'assertCodexWithin', 'effectiveModeOf']) expect(exported, gone).not.toContain(gone);
    expect(Object.keys(MODE_RANK)).toEqual(['plan', 'default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions']);
  });
});

describe('centralCap (the caller’s own mode, for its defaults)', () => {
  it('centralCap reads the central’s card, not its record, and unknown is default', () => {
    const central = makeCentral('global', null, { permissionMode: 'bypassPermissions' });
    expect(centralCap(makeCtx({ central, sessions: [cardOf(central, 'plan')] }).ctx)).toBe('plan');
    // No card yet: the record's mode.
    expect(centralCap(makeCtx({ central }).ctx)).toBe('bypassPermissions');
    // A mode AASC does not know (a Codex central's card has none): default.
    const codex = makeCentral('global', null, { cli: 'codex', permissionMode: null });
    expect(centralCap(makeCtx({ central: codex, sessions: [cardOf(codex, null)] }).ctx)).toBe('default');
    const odd = makeCentral('global', null, { permissionMode: 'yolo' });
    expect(centralCap(makeCtx({ central: odd, sessions: [cardOf(odd, 'yolo')] }).ctx)).toBe('default');
  });
});

describe('capOf', () => {
  it('a Claude central: its card’s mode', async () => {
    const central = makeCentral('global', null, { terminalId: 'term-c' });
    expect(await capOf(makeCtx({ central, sessions: [cardOf(central, 'auto')] }).ctx, async () => TURN)).toEqual({ mode: 'auto' });
  });

  it('a Codex central: its latest turn, never looser than its card, and plan when the turn is not known', async () => {
    const central = makeCentral('global', null, { cli: 'codex', terminalId: 'term-c' });
    const ctx = (mode: string | null) => makeCtx({ central, sessions: [cardOf(central, mode)] }).ctx;
    expect(await capOf(ctx('bypassPermissions'), async () => TURN)).toEqual({ mode: 'acceptEdits' });
    expect(await capOf(ctx('bypassPermissions'), async () => ({ ...TURN, sandbox: 'read-only', approval: 'never' }))).toEqual({ mode: 'plan' });
    expect(await capOf(ctx('default'), async () => ({ ...TURN, sandbox: 'danger-full-access', approval: 'never' }))).toEqual({ mode: 'default' });
    expect(await capOf(ctx('bypassPermissions'), async () => null)).toEqual({ mode: 'plan' });
  });
});
