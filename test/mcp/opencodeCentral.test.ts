// test/mcp/opencodeCentral.test.ts — a central that runs on OpenCode (Dec 17 2026).
//
// OpenCode takes no MCP flag on its command line that AASC could use. It reads a whole config from the
// OPENCODE_CONFIG_CONTENT variable instead, and expands `{env:NAME}` in it from its own environment. So an
// OpenCode central gets, in its PTY's environment only: the token (AASC_MCP_TOKEN, as every central), and
// OPENCODE_CONFIG_CONTENT naming the `aasc` server with the PLACEHOLDER `{env:AASC_MCP_TOKEN}`, never the token.
// Its launch line is typed as it is: nothing of ours is ever on it, so nothing has to be stripped from a stored one.
// Claude and Codex centrals are unchanged: no OPENCODE_CONFIG_CONTENT in their environment.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { centrals } from '../../server/mcp/centrals.js';
import { bareCliCommand, centralCliOf, prepareCentralLaunch } from '../../server/mcp/centralLaunch.js';
import {
  MCP_TOKEN_ENV,
  OPENCODE_CONFIG_ENV,
  agentOfLine,
  applyCentralLaunch,
  centralPtyEnv,
  opencodeConfigContent,
  stripCentralLaunch,
  wiredCliOf,
} from '../../server/mcp/launch.js';
import { defaultToolsets } from '../../server/mcp/centrals.js';
import { __resetMcpPortForTest, setMcpPort } from '../../server/mcp/runtime.js';
import { CORE_TOOLSETS } from '../../server/mcp/types.js';
import { config } from '../../server/serverConfig.js';
import { globalInput, makeMarker } from './centralFixtures.js';
import { PORT } from './launchFixtures.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

const PLACEHOLDER = `{env:${MCP_TOKEN_ENV}}`;
const ours = (port = PORT) => ({
  type: 'remote',
  url: `http://127.0.0.1:${port}/mcp`,
  headers: { Authorization: `Bearer ${PLACEHOLDER}` },
});

beforeEach(() => {
  config.mcp = { enabled: true };
  setMcpPort(PORT);
});
afterEach(() => {
  for (const record of centrals.list()) centrals.revoke(record.centralId);
  __resetMcpPortForTest();
});

describe('opencodeConfigContent', () => {
  it('names the aasc server over HTTP on the loopback port, with the token as a placeholder', () => {
    expect(JSON.parse(opencodeConfigContent(PORT))).toEqual({ mcp: { aasc: ours() } });
  });

  it('adds the server to a config of the person’s own, keeping everything else in it', () => {
    const own = JSON.stringify({ model: 'x/y', mcp: { mine: { type: 'local', command: ['m'] } } });
    expect(JSON.parse(opencodeConfigContent(PORT, own))).toEqual({
      model: 'x/y',
      mcp: { mine: { type: 'local', command: ['m'] }, aasc: ours() },
    });
  });

  it('replaces a config that is not a JSON object rather than pass it on broken', () => {
    expect(JSON.parse(opencodeConfigContent(PORT, 'not json'))).toEqual({ mcp: { aasc: ours() } });
    expect(JSON.parse(opencodeConfigContent(PORT, '[1]'))).toEqual({ mcp: { aasc: ours() } });
  });

  it('refuses a port that is not a TCP port', () => {
    expect(() => opencodeConfigContent(0)).toThrow(RangeError);
  });
});

describe('an OpenCode launch line', () => {
  it('is typed as it is: OpenCode gets no flag of ours', () => {
    for (const line of ['opencode --standalone\r', 'opencode --standalone -s ses_abcdefgh12 || opencode --standalone\r']) {
      expect(applyCentralLaunch(line, { port: PORT })).toBe(line);
      expect(stripCentralLaunch(line)).toBe(line);
    }
  });

  it('is read as OpenCode', () => {
    expect(agentOfLine('opencode --standalone')).toBe('opencode');
    expect(agentOfLine('claude --model opus')).toBe('claude');
    expect(agentOfLine('codex --yolo')).toBe('codex');
    expect(agentOfLine('agy')).toBeNull();
    expect(centralCliOf('opencode --auto')).toBe('opencode');
    expect(centralCliOf('/opt/homebrew/bin/opencode')).toBeNull();
    expect(centralCliOf('agy')).toBeNull();
  });

  it('a stored path to opencode becomes the bare word on a central’s relaunch', () => {
    expect(bareCliCommand('/opt/homebrew/bin/opencode --standalone')).toBe('opencode --standalone');
  });
});

describe('centralPtyEnv', () => {
  const base = { PATH: '/bin', HOME: '/h' };
  const wiring = { port: PORT, token: 'aasc_mcp_test-token' };

  it('gives an OpenCode central the token and its config, and the config names only the placeholder', () => {
    const env = centralPtyEnv(base, wiring, 'opencode');
    expect(env[MCP_TOKEN_ENV]).toBe(wiring.token);
    expect(JSON.parse(env[OPENCODE_CONFIG_ENV])).toEqual({ mcp: { aasc: ours() } });
    expect(env[OPENCODE_CONFIG_ENV]).not.toContain(wiring.token);
    expect(base).toEqual({ PATH: '/bin', HOME: '/h' });
  });

  it('gives a Claude or Codex central the token and nothing else, as before', () => {
    for (const cli of ['claude', 'codex', null] as const) {
      const env = centralPtyEnv(base, wiring, cli);
      expect(Object.keys(env).sort()).toEqual(['HOME', 'PATH', MCP_TOKEN_ENV].sort());
    }
  });

  it('keeps a person’s own OpenCode config for a Claude central, and merges ours into it for OpenCode', () => {
    const own = JSON.stringify({ theme: 'x' });
    expect(centralPtyEnv({ ...base, [OPENCODE_CONFIG_ENV]: own }, wiring, 'claude')[OPENCODE_CONFIG_ENV]).toBe(own);
    expect(JSON.parse(centralPtyEnv({ ...base, [OPENCODE_CONFIG_ENV]: own }, wiring, 'opencode')[OPENCODE_CONFIG_ENV]))
      .toEqual({ theme: 'x', mcp: { aasc: ours() } });
  });

  it('never hands on a token or an aasc config the server itself inherited', () => {
    const inherited = { ...base, [MCP_TOKEN_ENV]: 'aasc_mcp_inherited', [OPENCODE_CONFIG_ENV]: opencodeConfigContent(PORT + 1) };
    expect(centralPtyEnv(inherited, null, null)).toEqual(base);
    const env = centralPtyEnv(inherited, wiring, 'opencode');
    expect(env[MCP_TOKEN_ENV]).toBe(wiring.token);
    expect(JSON.parse(env[OPENCODE_CONFIG_ENV])).toEqual({ mcp: { aasc: ours() } });
  });
});

describe('an OpenCode central’s record', () => {
  it('is minted from a bare opencode command, with the core toolsets (a long tool list costs context)', () => {
    const marker = prepareCentralLaunch(
      { kind: 'global' },
      { command: 'opencode', permissionMode: null, workingDir: '/tmp', isLocal: true, roomExists: () => false, title: 'G' },
    );
    const record = centrals.byId(marker.centralId)!;
    expect(record.cli).toBe('opencode');
    expect(record.toolsets).toEqual(defaultToolsets('global', 'opencode'));
    expect(defaultToolsets('project', 'opencode')).toEqual([...CORE_TOOLSETS, 'resources', 'history']);
  });

  it('wiredCliOf reads the central’s own CLI, and a terminal’s own seat’s', () => {
    const record = centrals.mint(globalInput({ cli: 'opencode' }));
    expect(wiredCliOf(makeMarker(record.centralId), 'term-x')).toBe('opencode');
    expect(wiredCliOf(undefined, 'term-none')).toBeNull();
    const claude = centrals.mint(globalInput({ cli: 'claude', name: 'Other' }));
    expect(wiredCliOf(makeMarker(claude.centralId), 'term-y')).toBe('claude');
  });

  it('refuses an Agenda central on OpenCode', () => {
    expect(() => prepareCentralLaunch(
      { kind: 'agenda' },
      { command: 'opencode', permissionMode: null, workingDir: '/tmp', isLocal: true, roomExists: () => false },
    )).toThrow(/Agenda session must launch claude/);
  });
});
