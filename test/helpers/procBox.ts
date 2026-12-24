// test/helpers/procBox.ts — a Linux box's /proc, as text in a table.
//
// The box checks (cli/server/boxChecks.ts) take their file reads and CPU count as arguments. Tests
// hand them this table, so none reads the real /proc of the machine the suite runs on.
import type { BoxReads } from '../../cli/server/boxChecks.js';

/**
 * /proc/meminfo (trimmed), by default a 2 GB VPS with no swap. The neighbours stay in: MemFree,
 * SwapCached, SwapFree and VmallocTotal look like the three lines the parser wants.
 */
export function meminfo({ totalKb = 2_014_644, availableKb = 1_572_864, swapKb = 0 }: { totalKb?: number; availableKb?: number; swapKb?: number } = {}): string {
  const line = (key: string, kb: number): string => `${`${key}:`.padEnd(16)}${String(kb).padStart(8)} kB`;
  return [
    line('MemTotal', totalKb),
    line('MemFree', 127_508),
    line('MemAvailable', availableKb),
    line('Buffers', 61_628),
    line('Cached', 1_437_580),
    line('SwapCached', 4_096),
    line('SwapTotal', swapKb),
    line('SwapFree', swapKb),
    line('VmallocTotal', 34_359_738_367),
    line('CmaTotal', 0),
    '',
  ].join('\n');
}

export interface FakeProc extends BoxReads {
  /** Every path that was asked for, in order. */
  reads: string[];
  /** How many times the CPU count was asked for. */
  cpuCalls: () => number;
}

/**
 * A small VPS: 2 GB, no swap, 2 CPUs, cubic, and a kernel that hasn't loaded bbr. `over` replaces a
 * file's text; null takes the file away, so reading it throws as a missing file does.
 */
export function fakeProc(over: Record<string, string | null> = {}, cpus = 2): FakeProc {
  const files: Record<string, string | null> = {
    '/proc/meminfo': meminfo(),
    '/proc/sys/net/ipv4/tcp_congestion_control': 'cubic\n',
    '/proc/sys/net/ipv4/tcp_available_congestion_control': 'reno cubic\n',
    ...over,
  };
  const reads: string[] = [];
  let cpuCalls = 0;
  return {
    reads,
    cpuCalls: () => cpuCalls,
    readFile(path) {
      reads.push(path);
      const text = files[path];
      if (typeof text !== 'string') throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' });
      return text;
    },
    cpuCount() {
      cpuCalls += 1;
      return cpus;
    },
  };
}
