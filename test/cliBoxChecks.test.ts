// test/cliBoxChecks.test.ts — what `aasc-server doctor` and `status` know about the box they run on
// (cli/server/boxChecks.ts): its memory, swap, CPUs and TCP congestion control, and the advice a
// small VPS gets.
//
// Hermetic: the platform is an argument and every read is answered from a table
// (test/helpers/procBox.ts). No test reads this machine's /proc, starts a process or needs a server.
import { describe, it, expect } from 'vitest';
import { parseMemInfo, readBox, boxFactParts, boxAdvice, type BoxFacts } from '../cli/server/boxChecks.js';
import { fakeProc, meminfo } from './helpers/procBox.js';

const MEMINFO = '/proc/meminfo';
const CONGESTION = '/proc/sys/net/ipv4/tcp_congestion_control';
const AVAILABLE = '/proc/sys/net/ipv4/tcp_available_congestion_control';

/** The target user's machine: a 2 vCPU / 2 GB VPS with no swap, on the kernel's default cubic. */
const SMALL: BoxFacts = {
  totalMb: 1967, availableMb: 1536, swapTotalMb: 0, cpus: 2,
  congestionControl: 'cubic', availableCongestionControls: ['reno', 'cubic'],
};
/** Nothing to say about this one. */
const ROOMY: BoxFacts = {
  totalMb: 16008, availableMb: 12000, swapTotalMb: 2048, cpus: 8,
  congestionControl: 'bbr', availableCongestionControls: ['reno', 'cubic', 'bbr'],
};

const ADD_SWAP = 'sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile';
const FSTAB_LINE = '/swapfile none swap sw 0 0';
const USE_BBR = 'sudo sysctl -w net.core.default_qdisc=fq net.ipv4.tcp_congestion_control=bbr';
// As the owner pastes it: the \n stay two characters each, for printf to turn into line breaks.
const KEEP_BBR = String.raw`printf 'net.core.default_qdisc=fq\nnet.ipv4.tcp_congestion_control=bbr\n' | sudo tee /etc/sysctl.d/60-bbr.conf`;

describe('parseMemInfo', () => {
  it('reads total, available and swap, turning kB into MB', () => {
    expect(parseMemInfo(meminfo())).toEqual({ totalMb: 1967, availableMb: 1536, swapTotalMb: 0 });
    expect(parseMemInfo(meminfo({ totalKb: 8_388_608, availableKb: 6_291_456, swapKb: 2_097_152 })))
      .toEqual({ totalMb: 8192, availableMb: 6144, swapTotalMb: 2048 });
  });

  it('leaves a field null when its line is missing or holds no number', () => {
    // MemAvailable arrived in Linux 3.14: an older kernel has no such line.
    expect(parseMemInfo('MemTotal:        2014644 kB\nMemFree:          127508 kB\nSwapTotal:             0 kB\n'))
      .toEqual({ totalMb: 1967, availableMb: null, swapTotalMb: 0 });
    expect(parseMemInfo('MemTotal: lots\nSwapTotal:\n4096 kB\n')).toEqual({ totalMb: null, availableMb: null, swapTotalMb: null });
    expect(parseMemInfo('')).toEqual({ totalMb: null, availableMb: null, swapTotalMb: null });
  });
});

describe('readBox', () => {
  it('collects memory, CPUs and the TCP congestion control on Linux', () => {
    const proc = fakeProc();
    expect(readBox({ platform: 'linux', ...proc })).toEqual(SMALL);
    expect([...proc.reads].sort()).toEqual([MEMINFO, AVAILABLE, CONGESTION].sort());
  });

  it('returns null off Linux and reads nothing', () => {
    for (const platform of ['darwin', 'win32', 'freebsd'] as const) {
      const proc = fakeProc();
      expect(readBox({ platform, ...proc })).toBeNull();
      expect(proc.reads).toEqual([]);
      expect(proc.cpuCalls()).toBe(0);
    }
    // The same reads, on Linux, do give a box: the platform is what skipped them.
    expect(readBox({ platform: 'linux', ...fakeProc() })).not.toBeNull();
  });

  it('leaves a field null when its file cannot be read, and does not throw', () => {
    expect(readBox({ platform: 'linux', ...fakeProc({ [MEMINFO]: null }) }))
      .toEqual({ ...SMALL, totalMb: null, availableMb: null, swapTotalMb: null });
    expect(readBox({ platform: 'linux', ...fakeProc({ [CONGESTION]: null }) })).toEqual({ ...SMALL, congestionControl: null });
    expect(readBox({ platform: 'linux', ...fakeProc({ [AVAILABLE]: null }) })).toEqual({ ...SMALL, availableCongestionControls: null });
    expect(readBox({ platform: 'linux', ...fakeProc({ [MEMINFO]: null, [CONGESTION]: null, [AVAILABLE]: null }) })).toEqual({
      totalMb: null, availableMb: null, swapTotalMb: null, cpus: 2, congestionControl: null, availableCongestionControls: null,
    });
  });

  it('gives no CPU count rather than 0 or a throw', () => {
    expect(readBox({ platform: 'linux', ...fakeProc({}, 0) })).toEqual({ ...SMALL, cpus: null });
    expect(readBox({ platform: 'linux', ...fakeProc(), cpuCount: () => { throw new Error('no cpuinfo'); } })).toEqual({ ...SMALL, cpus: null });
  });

  it('keeps only plain algorithm names, so nothing in /proc can write to the terminal', () => {
    const odd = fakeProc({ [CONGESTION]: '\u001b[2Jcubic\n', [AVAILABLE]: 'reno \u001b]0;owned\u0007 cubic bbr\n' });
    expect(readBox({ platform: 'linux', ...odd })).toEqual({ ...SMALL, congestionControl: null, availableCongestionControls: ['reno', 'cubic', 'bbr'] });
    expect(readBox({ platform: 'linux', ...fakeProc({ [CONGESTION]: 'cubic\nbbr\n' }) })).toEqual({ ...SMALL, congestionControl: null });
    expect(readBox({ platform: 'linux', ...fakeProc({ [CONGESTION]: '\n', [AVAILABLE]: '\n' }) })).toEqual({ ...SMALL, congestionControl: null, availableCongestionControls: [] });
  });
});

describe('boxFactParts', () => {
  it('gives memory, swap and CPUs as three short phrases, GB to one decimal', () => {
    expect(boxFactParts(SMALL)).toEqual(['Memory 1.9 GB (1.5 GB free)', 'swap none', '2 CPUs']);
    expect(boxFactParts(ROOMY)).toEqual(['Memory 15.6 GB (11.7 GB free)', 'swap 2.0 GB', '8 CPUs']);
    expect(boxFactParts({ ...SMALL, cpus: 1 })[2]).toBe('1 CPU');
  });

  it('says what it could not read, instead of guessing', () => {
    expect(boxFactParts({ ...SMALL, availableMb: null })).toEqual(['Memory 1.9 GB', 'swap none', '2 CPUs']);
    expect(boxFactParts({ ...SMALL, totalMb: null, availableMb: null, swapTotalMb: null, cpus: null })).toEqual(['Memory unknown', 'swap unknown', 'CPUs unknown']);
  });
});

describe('boxAdvice', () => {
  const levels = (box: BoxFacts): string[] => boxAdvice(box).map((f) => f.level);
  /** The finding about one subject, found by a word only it uses. */
  const about = (box: BoxFacts, word: RegExp) => boxAdvice(box).find((f) => word.test(f.text));

  it('reads like this on a 2 GB VPS with no swap and cubic', () => {
    expect(boxAdvice(SMALL)).toEqual([
      { level: 'ok', text: 'Memory 1.9 GB (1.5 GB free), swap none, 2 CPUs' },
      { level: 'warn', text: [
        'One agent session uses 0.3 to 0.6 GB before it runs anything, and a build or test run adds more. With no swap, Linux ends a process when memory runs out.',
        `To add 2 GB of swap: ${ADD_SWAP}`,
        `To keep it after a restart, add this line to /etc/fstab: ${FSTAB_LINE}`,
      ].join('\n') },
      { level: 'note', text: [
        'To keep more sessions open than fit in memory, turn on "Sleep idle sessions": a sleeping session\'s CLI is closed, and it resumes when you open it in the dashboard.',
        'To turn it on: aasc-server sleep-idle 30',
      ].join('\n') },
      { level: 'note', text: [
        'TCP congestion control is cubic. On a link with packet loss, BBR usually keeps transfers much faster.',
        `To switch to BBR: sudo modprobe tcp_bbr && ${USE_BBR}`,
        `To keep it after a restart: ${KEEP_BBR}`,
      ].join('\n') },
    ]);
  });

  it('always starts with one line of facts, and says only that when there is nothing to do', () => {
    expect(boxAdvice(ROOMY)).toEqual([
      { level: 'ok', text: 'Memory 15.6 GB (11.7 GB free), swap 2.0 GB, 8 CPUs' },
      { level: 'ok', text: 'TCP congestion control is bbr.' },
    ]);
    const unread: BoxFacts = { totalMb: null, availableMb: null, swapTotalMb: null, cpus: null, congestionControl: null, availableCongestionControls: null };
    expect(boxAdvice(unread)).toEqual([{ level: 'ok', text: 'Memory unknown, swap unknown, CPUs unknown' }]);
  });

  it('warns only when memory is under 4 GB and there is no swap', () => {
    expect(levels({ ...SMALL, totalMb: 4095 })).toContain('warn');
    expect(levels({ ...SMALL, totalMb: 4096 })).not.toContain('warn');
    expect(levels({ ...SMALL, swapTotalMb: 2048 })).not.toContain('warn');
    // Unread is not the same as none: no warning it can't stand behind.
    expect(levels({ ...SMALL, swapTotalMb: null })).not.toContain('warn');
    expect(levels({ ...SMALL, totalMb: null })).not.toContain('warn');
  });

  it('gives the swap commands in the order they are run', () => {
    const { text } = boxAdvice(SMALL).find((f) => f.level === 'warn')!;
    expect(text).toContain(ADD_SWAP);
    expect(text).toContain(FSTAB_LINE);
    expect(text.indexOf('/etc/fstab')).toBeGreaterThan(text.indexOf(ADD_SWAP));
  });

  it('points at idle sleep when memory is 4 GB or less, swap or not', () => {
    expect(about(SMALL, /Sleep idle sessions/)).toMatchObject({ level: 'note' });
    expect(about({ ...SMALL, swapTotalMb: 2048 }, /Sleep idle sessions/)).toMatchObject({ level: 'note' });
    expect(about({ ...SMALL, totalMb: 4096 }, /Sleep idle sessions/)).toMatchObject({ level: 'note' });
    expect(about({ ...SMALL, totalMb: 4097 }, /Sleep idle sessions/)).toBeUndefined();
    expect(about({ ...SMALL, totalMb: null }, /Sleep idle sessions/)).toBeUndefined();
  });

  it('gives the idle-sleep command to run on the box, where the setting can be reached', () => {
    const [statement, ...steps] = about(SMALL, /Sleep idle sessions/)!.text.split('\n');
    // One sentence: what it is for, and what happens to a sleeping session.
    expect(statement).toMatch(/^To keep more sessions open than fit in memory, [^.]*\.$/);
    expect(statement).toContain('CLI is closed');
    expect(statement).toContain('resumes when you open it in the dashboard');
    expect(steps).toEqual(['To turn it on: aasc-server sleep-idle 30']);
    // Settings show it only on the server's own machine, and a headless box has no screen.
    // Never the dashboard's setting: its routes answer the server's own machine only.
    expect(statement).not.toMatch(/Settings|ADVANCED/);
  });

  it('suggests BBR over another congestion control, loading the module first when the kernel does not list it', () => {
    const listed = about({ ...SMALL, availableCongestionControls: ['reno', 'cubic', 'bbr'] }, /BBR/)!;
    expect(listed.level).toBe('note');
    expect(listed.text).toContain('TCP congestion control is cubic.');
    expect(listed.text).toContain(`To switch to BBR: ${USE_BBR}`);
    expect(listed.text).toContain(KEEP_BBR);
    expect(listed.text).not.toContain('modprobe');

    for (const available of [['reno', 'cubic'], [], null]) {
      const { text } = about({ ...SMALL, congestionControl: 'reno', availableCongestionControls: available }, /BBR/)!;
      expect(text).toContain('TCP congestion control is reno.');
      expect(text.indexOf('sudo modprobe tcp_bbr')).toBeGreaterThan(-1);
      expect(text.indexOf('sudo modprobe tcp_bbr')).toBeLessThan(text.indexOf(USE_BBR));
    }
  });

  it('says so when BBR is already on, and nothing when the setting could not be read', () => {
    expect(boxAdvice({ ...SMALL, congestionControl: 'bbr' }).at(-1)).toEqual({ level: 'ok', text: 'TCP congestion control is bbr.' });
    // A newer BBR under its own name is still BBR: no advice to step back to "bbr".
    expect(boxAdvice({ ...SMALL, congestionControl: 'bbr3' }).at(-1)).toEqual({ level: 'ok', text: 'TCP congestion control is bbr3.' });
    expect(levels({ ...SMALL, congestionControl: null })).toEqual(['ok', 'warn', 'note']);
    expect(about({ ...SMALL, congestionControl: null }, /congestion|BBR/)).toBeUndefined();
  });

  it('is plain text: no em or en dash, no emoji, no tab or other control character', () => {
    const texts = [SMALL, ROOMY, { ...SMALL, availableCongestionControls: ['bbr'] }].flatMap((box) => boxAdvice(box).map((f) => f.text));
    expect(texts.length).toBeGreaterThan(6);
    for (const text of texts) {
      expect(text).not.toMatch(/[\u2013\u2014]/);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      // A line break only ever separates the statement from its steps.
      expect(text.replace(/\n/g, '')).not.toMatch(/\p{Cc}/u);
    }
  });
});
