// test/mcp/codexMode.test.ts — what a Codex session may do, in AASC's permission ranks (server/mcp/codexMode.ts), and
// the flags that pin it. The config layers are stand-ins: no Codex runs here.
import { describe, expect, it } from 'vitest';
import {
  codexCapName,
  codexDefaultFor,
  codexModeName,
  codexWithin,
  countAllowRules,
  normalizeCodexConfig,
  pinCodexCommand,
  readCodexFlags,
  resolveCodexMode,
  turnModeOf,
  type CodexConfig,
  type CodexMode,
} from '../../server/mcp/codexMode.js';
import { relaunchCommandRefusal } from '../../server/mcp/relaunchRule.js';
import { applyClaudeLaunchFlags } from '../../server/config.js';

const mode = (over: Partial<CodexMode> = {}): CodexMode => ({
  sandbox: 'workspace-write', approval: 'on-request', network: false, extraRoots: false, reviewer: 'user', ...over,
});
const config = (over: Partial<CodexConfig> = {}): CodexConfig => ({
  sandbox: null, approval: null, network: false, extraRoots: false, reviewer: 'user', projectCode: false, ...over,
});

describe('codexModeName: the one table', () => {
  it.each<[string, Partial<CodexMode>, string]>([
    ['read-only, never', { sandbox: 'read-only', approval: 'never' }, 'plan'],
    ['read-only, on-request', { sandbox: 'read-only' }, 'default'],
    ['workspace, on-request', {}, 'acceptEdits'],
    ['workspace, never', { approval: 'never' }, 'auto'],
    ['workspace, network', { network: true }, 'auto'],
    ['workspace, automatic reviewer', { reviewer: 'auto' }, 'auto'],
    ['read-only, automatic reviewer', { sandbox: 'read-only', reviewer: 'auto' }, 'auto'],
    ['read-only, network', { sandbox: 'read-only', network: true }, 'auto'],
    ['workspace, extra roots', { extraRoots: true }, 'bypassPermissions'],
    ['workspace, extra roots, never', { extraRoots: true, approval: 'never' }, 'bypassPermissions'],
    ['full access, on-request', { sandbox: 'danger-full-access' }, 'bypassPermissions'],
    ['full access, never', { sandbox: 'danger-full-access', approval: 'never' }, 'bypassPermissions'],
  ])('%s', (_n, over, want) => expect(codexModeName(mode(over))).toBe(want));
});

describe('a Codex central’s own cap never rounds up', () => {
  it.each<[string, Partial<CodexMode>, string]>([
    ['read-only, never, automatic reviewer', { sandbox: 'read-only', approval: 'never', reviewer: 'auto' }, 'plan'],
    ['read-only, on-request, automatic reviewer', { sandbox: 'read-only', reviewer: 'auto' }, 'default'],
    ['workspace, on-request, network', { network: true }, 'acceptEdits'],
    ['workspace, on-request, extra roots', { extraRoots: true }, 'acceptEdits'],
    ['workspace, never, extra roots', { extraRoots: true, approval: 'never' }, 'auto'],
    ['full access, on-request', { sandbox: 'danger-full-access' }, 'bypassPermissions'],
  ])('%s', (_n, over, want) => expect(codexCapName(mode(over))).toBe(want));

  it('a Codex worker is compared part by part, whatever the ranks say', () => {
    const own = mode({ approval: 'never' });
    expect(codexWithin(own, own)).toBe(true);
    expect(codexWithin(mode({ sandbox: 'read-only' }), own)).toBe(true);
    for (const looser of [{ network: true }, { extraRoots: true }, { reviewer: 'auto' as const }, { sandbox: 'danger-full-access' as const }]) {
      expect(codexWithin(mode(looser), own)).toBe(false);
    }
    expect(codexWithin(mode({ approval: 'never' }), mode())).toBe(false);
    expect(codexWithin(mode({ sandbox: 'danger-full-access' }), mode({ sandbox: 'danger-full-access', approval: 'never' }))).toBe(true);
    // Full access has the network and every root already.
    expect(codexWithin(mode({ network: true, extraRoots: true }), mode({ sandbox: 'danger-full-access', approval: 'never' }))).toBe(true);
  });
});

it('a project layer with anything but plain settings runs the project’s own code', () => {
  const layers = (c: unknown) => ({ config: {}, layers: [{ name: { type: 'project', dotCodexFolder: '/a/.codex' }, config: c }] });
  expect(normalizeCodexConfig(layers({ model: 'x', sandbox_mode: 'read-only' }))?.projectCode).toBe(false);
  for (const c of [{ mcp_servers: {} }, { hooks: {} }, { notify: [] }, { shell_environment_policy: {} }, null, undefined]) {
    expect(normalizeCodexConfig(layers(c))?.projectCode).toBe(true);
  }
});

it('a model is never a flag or a subcommand, and an override never breaks out of its quotes', () => {
  for (const line of ["codex -c \"model_reasoning_effort=x' --add-dir /Users '\"", 'codex --model resume', 'codex -m fork', 'codex --model --yolo']) {
    expect(readCodexFlags(line), line).toBeNull();
  }
});

describe('codexDefaultFor', () => {
  it('is the safe default no looser than the caller', () => {
    expect(codexDefaultFor('plan')).toMatchObject({ sandbox: 'read-only', approval: 'never', network: false });
    expect(codexDefaultFor('default')).toMatchObject({ sandbox: 'read-only', approval: 'on-request', network: false });
    for (const cap of ['acceptEdits', 'auto', 'dontAsk', 'bypassPermissions']) {
      expect(codexDefaultFor(cap)).toMatchObject({ sandbox: 'workspace-write', approval: 'on-request', network: false });
    }
  });
});

describe('normalizeCodexConfig', () => {
  const raw = (c: Record<string, unknown>, layers: unknown[] = []) => ({ config: c, layers });
  it('reads the effective pair, network and roots', () => {
    expect(normalizeCodexConfig(raw({ approval_policy: 'never', sandbox_mode: 'danger-full-access', approvals_reviewer: 'user' }))).toEqual(
      config({ approval: 'never', sandbox: 'danger-full-access' }),
    );
    expect(
      normalizeCodexConfig(raw({ sandbox_workspace_write: { network_access: true, writable_roots: ['/x'] }, approvals_reviewer: null })),
    ).toEqual(config({ network: true, extraRoots: true }));
    expect(normalizeCodexConfig(raw({ approvals_reviewer: 'auto_review' }))?.reviewer).toBe('auto');
  });
  it.each<[string, unknown]>([
    ['nothing', null],
    ['no config', {}],
    ['no layers', { config: {} }],
    ['an approval object', raw({ approval_policy: { granular: {} } })],
    ['an approval it does not know', raw({ approval_policy: 'untrusted' })],
    ['a sandbox it does not know', raw({ sandbox_mode: 'external' })],
    ['a permission profile', raw({ default_permissions: ':danger-full-access' })],
    ['a legacy profile', raw({ profile: 'w' })],
    ['a profile layer', raw({}, [{ name: { type: 'user', profile: 'w' } }])],
    ['roots that are no list', raw({ sandbox_workspace_write: { writable_roots: 'x' } })],
    ['network that is no boolean', raw({ sandbox_workspace_write: { network_access: 'yes' } })],
    ['a project config the folder is not trusted for yet', raw({}, [{ name: { type: 'project' }, disabledReason: 'trust it' }])],
  ])('cannot be determined: %s', (_n, value) => expect(normalizeCodexConfig(value)).toBeNull());
});

describe('readCodexFlags', () => {
  it('reads each way a line says it', () => {
    expect(readCodexFlags('codex')).toEqual({});
    expect(readCodexFlags('codex --sandbox read-only --ask-for-approval=never')).toEqual({ sandbox: 'read-only', approval: 'never' });
    expect(readCodexFlags('codex -s workspace-write -a on-request resume abc')).toEqual({ sandbox: 'workspace-write', approval: 'on-request' });
    expect(readCodexFlags('codex -c sandbox_workspace_write.network_access=true -c approvals_reviewer=user')).toEqual({ network: true, reviewer: 'user' });
    for (const flag of ['--yolo', '--dangerously-bypass-approvals-and-sandbox']) {
      expect(readCodexFlags(`codex ${flag}`)).toEqual({ sandbox: 'danger-full-access', approval: 'never' });
    }
    expect(readCodexFlags(`codex -c 'model_reasoning_effort="high"' --model gpt-5`)).toEqual({});
  });
  it.each([
    'codex --full-auto', 'codex -a untrusted', 'codex -a on-failure', 'codex -p work', 'codex --profile=work', 'codex --add-dir /x',
    'codex -s read-only -s danger-full-access', 'codex -s read-only --yolo', 'codex -s', 'codex -s other', "codex 'open",
    'codex -c sandbox_mode=danger-full-access', 'codex -c approval_policy=never', 'codex --approve-for-me', 'codex -C /x', 'claude',
    'codex -sdanger-full-access', 'codex -anever', 'codex fix it', 'codex -c sandbox_workspace_write.network_access=maybe', 'codex || codex',
  ])('cannot be determined: %s', (line) => expect(readCodexFlags(line)).toBeNull());
});

describe('resolveCodexMode', () => {
  it('flags win over the config; what they leave out comes from it', () => {
    const loose = config({ approval: 'never', sandbox: 'danger-full-access' });
    expect(resolveCodexMode({}, loose)).toEqual(mode({ sandbox: 'danger-full-access', approval: 'never' }));
    expect(resolveCodexMode({ sandbox: 'workspace-write' }, loose)).toEqual(mode({ approval: 'never' }));
    expect(resolveCodexMode({ sandbox: 'read-only', approval: 'on-request' }, loose)).toEqual(mode({ sandbox: 'read-only' }));
    expect(resolveCodexMode({}, config())).toEqual(mode());
  });
  it('the roots and network of the config count for a workspace sandbox only; a network flag wins', () => {
    const c = config({ network: true, extraRoots: true });
    expect(resolveCodexMode({ sandbox: 'workspace-write' }, c)).toEqual(mode({ network: true, extraRoots: true }));
    expect(resolveCodexMode({ sandbox: 'workspace-write', network: false }, c)).toEqual(mode({ extraRoots: true }));
    expect(resolveCodexMode({ sandbox: 'read-only' }, c)).toEqual(mode({ sandbox: 'read-only' }));
  });
});

describe('pinCodexCommand', () => {
  it('puts every choice on the line, once, in a line the relaunch rule and the terminals route take', () => {
    const line = pinCodexCommand('codex', mode({ sandbox: 'read-only', approval: 'never' }));
    expect(line).toBe('codex --sandbox read-only --ask-for-approval never -c sandbox_workspace_write.network_access=false -c approvals_reviewer=user');
    expect(relaunchCommandRefusal(line)).toBeNull();
    expect(line).not.toMatch(/[;|&$`\\!><()\n\r{}[\]]/);
    expect(readCodexFlags(line as string)).toEqual({ sandbox: 'read-only', approval: 'never', network: false, reviewer: 'user' });
    expect(pinCodexCommand(line as string, mode())).toBe(pinCodexCommand('codex', mode()));
  });
  it('replaces old choices, bypass flags too, and keeps the rest, in front of a subcommand', () => {
    const pinned = pinCodexCommand('codex --yolo --model gpt-5 -c model_reasoning_effort="high" resume abc', mode());
    expect(pinned).toContain('--model gpt-5');
    expect(pinned).toContain('resume abc');
    expect(pinned).not.toContain('--yolo');
    expect(readCodexFlags(pinned as string)).toEqual({ sandbox: 'workspace-write', approval: 'on-request', network: false, reviewer: 'user' });
  });
  it('survives the model and effort rewrite of a relaunch', () => {
    const line = applyClaudeLaunchFlags(pinCodexCommand('codex', mode()) as string, 'gpt-5', 'low', { replace: true });
    expect(readCodexFlags(line)).toEqual({ sandbox: 'workspace-write', approval: 'on-request', network: false, reviewer: 'user' });
  });
  it('is null for a line it cannot read', () => {
    for (const line of ['codex -p work', 'codex || codex', 'claude', 'codex --full-auto']) expect(pinCodexCommand(line, mode())).toBeNull();
  });
});

describe('turnModeOf', () => {
  const turn = (p: Record<string, unknown>) => ({ approvals_reviewer: 'user', ...p });
  it('reads a turn’s own policy', () => {
    expect(turnModeOf(turn({ approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' } }))).toEqual(
      mode({ sandbox: 'danger-full-access', approval: 'never' }),
    );
    expect(turnModeOf(turn({ approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write', network_access: true, writable_roots: ['/x'] } }))).toEqual(
      mode({ network: true, extraRoots: true }),
    );
    expect(turnModeOf({ approval_policy: 'on-request', sandbox_policy: { type: 'read-only' }, approvals_reviewer: 'auto_review' })?.reviewer).toBe('auto');
  });
  it('is null for anything it does not know', () => {
    for (const bad of [null, {}, turn({ approval_policy: 'untrusted', sandbox_policy: { type: 'read-only' } }), turn({ approval_policy: 'never', sandbox_policy: { type: 'external-sandbox' } }), turn({ approval_policy: 'never' })]) {
      expect(turnModeOf(bad)).toBeNull();
    }
  });
});

describe('countAllowRules', () => {
  it('counts allow rules, not comments, prompts or denials', () => {
    expect(countAllowRules('prefix_rule(pattern=["a"], decision="allow")\n# decision="allow"\nprefix_rule(pattern=["b"], decision = "prompt")\nprefix_rule(pattern=["c"],\n decision="allow")')).toBe(2);
  });
});

it('a relaunch refuses the flags Codex no longer takes', () => {
  for (const line of ['codex --full-auto', 'codex -a untrusted', 'codex --ask-for-approval on-failure']) {
    expect(relaunchCommandRefusal(line)).not.toBeNull();
  }
});
