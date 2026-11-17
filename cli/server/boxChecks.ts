/**
 * What this box can hold (Nov 2026): its memory, swap, CPUs and TCP congestion control, and the advice
 * `aasc-server doctor` gives a small VPS (2 vCPU / 2 GB, no swap). `status` prints the facts.
 *
 * Pure: nothing is read at import, and every read comes in as an argument (index.ts passes the real
 * /proc and os.cpus(), tests pass text). Linux only: elsewhere `readBox` answers null and the callers
 * print nothing. A file that can't be read leaves its fact null; nothing here throws.
 */

/** /proc/meminfo's three lines in MB (the file counts in kB). */
export interface MemInfo {
  totalMb: number | null;
  /** MemAvailable, what a new program could still use: printed as "free". */
  availableMb: number | null;
  /** 0 is "no swap"; null is "could not tell". */
  swapTotalMb: number | null;
}

export interface BoxFacts extends MemInfo {
  cpus: number | null;
  /** The TCP congestion control in use, e.g. "cubic". */
  congestionControl: string | null;
  /** The ones the kernel has loaded, e.g. ["reno", "cubic"]: bbr is often a module that isn't yet. */
  availableCongestionControls: string[] | null;
}

/** This machine, as the box checks read it. */
export interface BoxReads {
  /** A file's text. A throw leaves the fact it feeds null. */
  readFile(path: string): string;
  /** os.cpus().length */
  cpuCount(): number;
}

export interface BoxSources extends BoxReads { platform: NodeJS.Platform }

export type BoxLevel = 'ok' | 'note' | 'warn';

/** One thing to tell the owner. The first line of `text` states it; each further line is a step to take. */
export interface BoxFinding { level: BoxLevel; text: string }

const MEMINFO = '/proc/meminfo';
const CONGESTION_CONTROL = '/proc/sys/net/ipv4/tcp_congestion_control';
const AVAILABLE_CONGESTION_CONTROLS = '/proc/sys/net/ipv4/tcp_available_congestion_control';

const KB_PER_MB = 1024;
const MB_PER_GB = 1024;
/** At or under this, a few sessions fill the memory; under it with no swap, a build can end one. */
const SMALL_BOX_MB = 4 * MB_PER_GB;

// [ \t] and not \s: an empty value must not borrow the number on the next line. At most 15 digits, so
// the number stays exact.
const MEM_TOTAL = /^MemTotal:[ \t]*(\d{1,15})\b/m;
const MEM_AVAILABLE = /^MemAvailable:[ \t]*(\d{1,15})\b/m;
const SWAP_TOTAL = /^SwapTotal:[ \t]*(\d{1,15})\b/m;

/** A congestion control's name as the kernel lists it ("cubic", "bbr", "bpf_cubic"). Nothing else from /proc is ever printed. */
const ALGORITHM_NAME = /^[\w.-]{1,32}$/;

export function parseMemInfo(text: string): MemInfo {
  const mb = (line: RegExp): number | null => {
    const kb = line.exec(text);
    return kb ? Math.round(Number(kb[1]) / KB_PER_MB) : null;
  };
  return { totalMb: mb(MEM_TOTAL), availableMb: mb(MEM_AVAILABLE), swapTotalMb: mb(SWAP_TOTAL) };
}

function countCpus(cpuCount: () => number): number | null {
  try {
    const count = cpuCount();
    // os.cpus() is empty where the kernel won't say: that is "unknown", not "none".
    return Number.isInteger(count) && count > 0 ? count : null;
  } catch {
    return null;
  }
}

/** The facts on Linux, null anywhere else (nothing is read there). */
export function readBox({ platform, readFile, cpuCount }: BoxSources): BoxFacts | null {
  if (platform !== 'linux') return null;
  const read = (path: string): string | null => {
    // No /proc, or a container that hides the file: the fact stays unknown.
    try { return readFile(path); } catch { return null; }
  };
  const current = read(CONGESTION_CONTROL)?.trim() ?? '';
  const available = read(AVAILABLE_CONGESTION_CONTROLS);
  return {
    ...parseMemInfo(read(MEMINFO) ?? ''),
    cpus: countCpus(cpuCount),
    congestionControl: ALGORITHM_NAME.test(current) ? current : null,
    availableCongestionControls: available === null ? null : available.split(/\s+/).filter((name) => ALGORITHM_NAME.test(name)),
  };
}

const gb = (mb: number): string => `${(mb / MB_PER_GB).toFixed(1)} GB`;

/** "Memory 1.9 GB (1.5 GB free)", "swap none", "2 CPUs": doctor joins them with commas, status with its dots. */
export function boxFactParts(box: BoxFacts): string[] {
  const free = box.availableMb === null ? '' : ` (${gb(box.availableMb)} free)`;
  return [
    box.totalMb === null ? 'Memory unknown' : `Memory ${gb(box.totalMb)}${free}`,
    box.swapTotalMb === null ? 'swap unknown' : `swap ${box.swapTotalMb === 0 ? 'none' : gb(box.swapTotalMb)}`,
    box.cpus === null ? 'CPUs unknown' : `${box.cpus} ${box.cpus === 1 ? 'CPU' : 'CPUs'}`,
  ];
}

/** Under 4 GB with no swap. Swap it couldn't read is not "none": no warning it can't stand behind. */
function swapWarning(box: BoxFacts): BoxFinding | null {
  if (box.totalMb === null || box.totalMb >= SMALL_BOX_MB || box.swapTotalMb !== 0) return null;
  return {
    level: 'warn',
    text: [
      'One agent session uses 0.3 to 0.6 GB before it runs anything, and a build or test run adds more. With no swap, Linux ends a process when memory runs out.',
      'To add 2 GB of swap: sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile',
      'To keep it after a restart, add this line to /etc/fstab: /swapfile none swap sw 0 0',
    ].join('\n'),
  };
}

/**
 * 4 GB or less, swap or not: the setting is "Sleep idle sessions" (server/sessionSleep.ts), off by
 * default. Its routes answer this machine only (isLocalRequest), so a dashboard opened from another
 * device does not show it: the step is the admin command that switches it on the box (sleepIdle.ts).
 */
function sleepNote(box: BoxFacts): BoxFinding | null {
  if (box.totalMb === null || box.totalMb > SMALL_BOX_MB) return null;
  return {
    level: 'note',
    text: [
      'To keep more sessions open than fit in memory, turn on "Sleep idle sessions": a sleeping session\'s CLI is closed, and it resumes when you open it in the dashboard.',
      'To turn it on: aasc-server sleep-idle 30',
    ].join('\n'),
  };
}

function congestionFinding(box: BoxFacts): BoxFinding | null {
  const current = box.congestionControl;
  if (current === null) return null;
  // bbr2 and bbr3 are BBR under their own names: no advice to step back to "bbr".
  if (current.startsWith('bbr')) return { level: 'ok', text: `TCP congestion control is ${current}.` };
  // bbr is often a module the kernel hasn't loaded yet. A list it couldn't read counts as "not loaded":
  // loading it a second time changes nothing.
  const load = box.availableCongestionControls?.includes('bbr') ? '' : 'sudo modprobe tcp_bbr && ';
  return {
    level: 'note',
    text: [
      `TCP congestion control is ${current}. On a link with packet loss, BBR usually keeps transfers much faster.`,
      `To switch to BBR: ${load}sudo sysctl -w net.core.default_qdisc=fq net.ipv4.tcp_congestion_control=bbr`,
      // The \n reach the terminal as two characters each: printf turns them into the file's line breaks.
      "To keep it after a restart: printf 'net.core.default_qdisc=fq\\nnet.ipv4.tcp_congestion_control=bbr\\n' | sudo tee /etc/sysctl.d/60-bbr.conf",
    ].join('\n'),
  };
}

/** What to tell the owner about this box, in one order: the facts, then swap, idle sleep and the network. */
export function boxAdvice(box: BoxFacts): BoxFinding[] {
  const facts: BoxFinding = { level: 'ok', text: boxFactParts(box).join(', ') };
  return [facts, swapWarning(box), sleepNote(box), congestionFinding(box)].filter((finding): finding is BoxFinding => finding !== null);
}
