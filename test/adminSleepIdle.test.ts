// test/adminSleepIdle.test.ts — `aasc-server sleep-idle [off|<minutes>|status]`: the headless owner's
// switch for "Sleep idle sessions". The setting's routes answer the server's own machine only, so a
// dashboard opened from another device can never change it, and `doctor` recommends it for a small box.
//
// Hermetic: the server is a fake `client` that records each request, and the wiring is checked by
// reading the sources, as test/httpCompressionWiring.test.ts does. Nothing is started.
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { describe, it, expect, vi } from 'vitest';
import { runSleepIdle } from '../cli/server/sleepIdle.js';
import { boxAdvice, type BoxFacts } from '../cli/server/boxChecks.js';
import { EXIT, type AdminClient, type AdminResponse } from '../cli/server/http.js';
import { SLEEP_CHOICES } from '../src/lib/sessionSleepChoices.js';
import { ADMIN_COMMANDS, COMMANDS, parseCli, planTool } from '../bin/cliPlan.js';

const ROUTE = '/api/session-sleep-setting';
const GET = `GET ${ROUTE}`;
const PUT = `PUT ${ROUTE}`;

function fakeClient(responses: Record<string, AdminResponse>) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const client: AdminClient = {
    request: vi.fn(async (method, path, body) => {
      calls.push({ method, path, body });
      return responses[`${method} ${path}`] ?? { status: 404, body: {} };
    }),
  };
  return { client, calls };
}

const run = async (args: string[], responses: Record<string, AdminResponse>, json = false) => {
  const lines: string[] = [];
  const fake = fakeClient(responses);
  const code = await runSleepIdle({ client: fake.client, args, json, out: (l) => lines.push(l) });
  return { code, lines, calls: fake.calls };
};

/** The server's answer when the setting is `idleMinutes` (server/sessionSleep.ts). */
const setting = (idleMinutes: number): AdminResponse => ({ status: 200, body: { ok: true, idleMinutes, choices: [...SLEEP_CHOICES] } });

const OFF_LINES = [
  'Sleep idle sessions: off',
  '  A session keeps its CLI running, and the memory it holds, however long it is left idle.',
];
const AFTER_30_LINES = [
  'Sleep idle sessions: after 30 minutes',
  '  A session that has been idle that long has its CLI closed, to free memory. Its card stays, and it resumes when you open it in the dashboard.',
];

/** The target user's machine: a 2 vCPU / 2 GB VPS with no swap. */
const SMALL_BOX: BoxFacts = {
  totalMb: 1967, availableMb: 1536, swapTotalMb: 0, cpus: 2,
  congestionControl: 'cubic', availableCongestionControls: ['reno', 'cubic'],
};

describe('aasc-server sleep-idle', () => {
  it('reports the setting with no argument or `status`', async () => {
    for (const args of [[], ['status']]) {
      const off = await run(args, { [GET]: setting(0) });
      expect(off.code).toBe(EXIT.OK);
      expect(off.calls).toEqual([{ method: 'GET', path: ROUTE }]);
      expect(off.lines).toEqual(OFF_LINES);

      const on = await run(args, { [GET]: setting(30) });
      expect(on.code).toBe(EXIT.OK);
      expect(on.lines).toEqual(AFTER_30_LINES);
    }
  });

  it('prints JSON with --json, and nothing else', async () => {
    const read = await run([], { [GET]: setting(30) }, true);
    expect(JSON.parse(read.lines.join('\n'))).toEqual({ idleMinutes: 30 });
    const saved = await run(['off'], { [PUT]: setting(0) }, true);
    expect(JSON.parse(saved.lines.join('\n'))).toEqual({ idleMinutes: 0 });
  });

  it('turns it off with PUT 0, for `off` and for 0 itself', async () => {
    for (const word of ['off', '0']) {
      const { code, lines, calls } = await run([word], { [PUT]: setting(0) });
      expect(code, word).toBe(EXIT.OK);
      expect(calls, word).toEqual([{ method: 'PUT', path: ROUTE, body: { idleMinutes: 0 } }]);
      expect(lines, word).toEqual(OFF_LINES);
    }
  });

  it('sets the idle time with PUT <minutes>', async () => {
    const { code, lines, calls } = await run(['30'], { [PUT]: setting(30) });
    expect(code).toBe(EXIT.OK);
    // A number, as the route wants it, not the word that was typed.
    expect(calls).toEqual([{ method: 'PUT', path: ROUTE, body: { idleMinutes: 30 } }]);
    expect(lines).toEqual(AFTER_30_LINES);
  });

  it('takes every value the server takes', async () => {
    expect(SLEEP_CHOICES.length).toBeGreaterThan(2);
    for (const minutes of SLEEP_CHOICES) {
      const { code, calls } = await run([String(minutes)], { [PUT]: setting(minutes) });
      expect(code, String(minutes)).toBe(EXIT.OK);
      expect(calls, String(minutes)).toEqual([{ method: 'PUT', path: ROUTE, body: { idleMinutes: minutes } }]);
    }
  });

  it('says an hour or more in hours or days as well', async () => {
    const state = async (minutes: number): Promise<string> => (await run([], { [GET]: setting(minutes) })).lines[0];
    expect(await state(15)).toBe('Sleep idle sessions: after 15 minutes');
    expect(await state(60)).toBe('Sleep idle sessions: after 60 minutes (1 hour)');
    expect(await state(240)).toBe('Sleep idle sessions: after 240 minutes (4 hours)');
    expect(await state(1440)).toBe('Sleep idle sessions: after 1440 minutes (1 day)');
    expect(await state(10080)).toBe('Sleep idle sessions: after 10080 minutes (7 days)');
  });

  it('rejects anything else as a usage error, without asking the server', async () => {
    const refused = [
      ['maybe'], ['on'], ['45'], ['1'], ['-30'], ['30.5'], ['030'], ['+30'], ['3e1'], ['0x1e'], ['30m'], [' 30'], [''],
      ['off', 'now'], ['30', '60'], ['status', 'please'],
    ];
    for (const args of refused) {
      const { code, lines, calls } = await run(args, {});
      expect(code, JSON.stringify(args)).toBe(EXIT.USAGE);
      expect(calls, JSON.stringify(args)).toEqual([]);
      expect(lines, JSON.stringify(args)).toHaveLength(1);
      expect(lines[0]).toMatch(/^Usage: aasc-server sleep-idle off\|<minutes>\|status \[--json\]/);
      // The values it takes, from the one list the server and the dashboard's menu share. 0 is `off`.
      expect(lines[0].match(/\b\d+\b/g)?.map(Number)).toEqual(SLEEP_CHOICES.filter((minutes) => minutes !== 0));
    }
  });

  it("passes the server's refusal on", async () => {
    const save = await run(['30'], { [PUT]: { status: 500, body: { ok: false, error: 'Could not save the setting' } } });
    expect(save.code).toBe(EXIT.FAILED);
    expect(save.lines).toEqual(['Could not save the setting']);

    // The route answers 404 to a request it does not take for its own machine.
    const read = await run([], { [GET]: { status: 404, body: { ok: false, error: 'Not found' } } });
    expect(read.code).toBe(EXIT.FAILED);
    expect(read.lines).toEqual(['Not found']);

    const bare = await run(['off'], { [PUT]: { status: 503, body: {} } });
    expect(bare.code).toBe(EXIT.FAILED);
    expect(bare.lines).toEqual(['Could not save the setting (HTTP 503)']);
  });

  it('reports what the server kept, not what was asked', async () => {
    const { lines } = await run(['30'], { [PUT]: setting(15) });
    expect(lines[0]).toBe('Sleep idle sessions: after 15 minutes');
  });

  it('fails when the answer carries no setting, instead of guessing one', async () => {
    const bodies = [{}, { ok: true }, { idleMinutes: '30' }, { idleMinutes: -30 }, { idleMinutes: 1.5 }, { idleMinutes: null }, null, { error: '<html>another program</html>' }];
    for (const body of bodies) {
      for (const [args, key] of [[[], GET], [['30'], PUT]] as const) {
        const { code, lines } = await run([...args], { [key]: { status: 200, body } });
        expect(code, JSON.stringify(body)).toBe(EXIT.FAILED);
        expect(lines, JSON.stringify(body)).toHaveLength(1);
        expect(lines[0], JSON.stringify(body)).not.toMatch(/Sleep idle sessions/);
      }
    }
  });

  it('is plain text: no em or en dash, no emoji, no control character', async () => {
    const texts = [
      ...(await run([], { [GET]: setting(0) })).lines,
      ...(await run(['30'], { [PUT]: setting(30) })).lines,
      ...(await run(['10080'], { [PUT]: setting(10080) })).lines,
      ...(await run(['maybe'], {})).lines,
    ];
    expect(texts).toHaveLength(7);
    for (const text of texts) {
      expect(text).not.toMatch(/[–—]/);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toMatch(/\p{Cc}/u);
    }
  });

  it('takes the command doctor gives a small box, so that advice can be followed', async () => {
    const note = boxAdvice(SMALL_BOX).find((finding) => /Sleep idle sessions/.test(finding.text));
    const step = note?.text.split('\n')[1] ?? '';
    const typed = /^To turn it on: aasc-server sleep-idle (\S+)$/.exec(step)?.[1] ?? '';
    expect(typed, `the step: ${JSON.stringify(step)}`).not.toBe('');
    const { code, calls } = await run([typed], { [PUT]: setting(Number(typed)) });
    expect(code).toBe(EXIT.OK);
    expect(calls).toEqual([{ method: 'PUT', path: ROUTE, body: { idleMinutes: Number(typed) } }]);
    expect(Number(typed)).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Wired wherever share-default is: bin/cliPlan.js, cli/server/index.ts, bin/cli.js
// ---------------------------------------------------------------------------

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const source = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('aasc-server sleep-idle, wired where share-default is', () => {
  it('is a command aasc-server knows, not an unknown one', () => {
    expect(parseCli(['sleep-idle', '30', '--json'])).toEqual({ command: 'sleep-idle', rest: ['30', '--json'], setup: false });
    expect(ADMIN_COMMANDS).toContain('sleep-idle');
  });

  it('runs the admin CLI with the data folder, as share-default does', () => {
    const options = { projectRoot: ROOT, rest: ['--data-dir', '/srv/aasc', '30', '--json'], env: { PATH: '/bin' }, platform: 'linux' as const, home: '/home/u' };
    const plan = planTool('sleep-idle', options);
    const model = planTool('share-default', options);
    expect(plan.args.slice(-5)).toEqual(['sleep-idle', '--data-dir', '/srv/aasc', '30', '--json']);
    expect(plan).toEqual({ ...model, args: model.args.map((arg: string) => (arg === 'share-default' ? 'sleep-idle' : arg)) });
  });

  it('is one of the commands the admin CLI takes, and runs runSleepIdle', () => {
    const index = source('cli/server/index.ts');
    const taken = /const COMMANDS = \[([^\]]*)\] as const;/.exec(index)?.[1] ?? '';
    // Everything bin/cliPlan.js hands the admin CLI is a command it takes: one missing there ends in "usage: admin.cjs".
    for (const command of ADMIN_COMMANDS) expect(taken, command).toContain(`'${command}'`);
    expect(index).toMatch(/case 'sleep-idle': \{\s*const \{ client \} = adminClient\(args\);\s*return runSleepIdle\(\{ client, args: args\.rest, json: args\.json, out \}\);\s*\}/);
  });

  it('has its line in the usage text, in the same column as every other command', () => {
    const usage = /const USAGE = `([\s\S]*?)`;/.exec(source('bin/cli.js'))?.[1] ?? '';
    const rows = usage.split('\n').filter((line) => /^ {2}\S/.test(line));
    expect(rows).toContain('  sleep-idle            close the CLI of a session left idle, to free memory · off|<minutes>|status');
    // Every command has one row, and every description starts in the same column.
    for (const command of COMMANDS) expect(rows.filter((row) => row.startsWith(`  ${command} `)), command).toHaveLength(1);
    const columns = rows.map((row) => /^ {2}\S+ +/.exec(row)?.[0].length);
    expect([...new Set(columns)], 'the column each description starts in').toHaveLength(1);
  });
});
