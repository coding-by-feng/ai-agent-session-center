
import { stripAnsi } from '../src/lib/ansi.js';

export type FaultKind = 'api_error' | 'rate_limit' | 'network' | 'usage_limit';

export interface FaultMatch {
  kind: FaultKind;
  
  line: string;
}


const MAX_FAULT_LINE = 200;


const CARRY_BYTES = 512;


const MAX_SCAN_BYTES = 8192;


const DEDUPE_MS = 60_000;


const FAULT_PATTERNS: ReadonlyArray<{ kind: FaultKind; re: RegExp }> = [
  {
    // The plan's usage limit (Nov 18 2026): Claude Code's "You've hit your 5-hour | weekly | session limit
    // · resets 1:30pm (Pacific/Auckland)", Codex's "You've hit your usage limit. … try again in 2 days",
    // Claude's older "Claude AI usage limit reached|<epoch>". Not transient: it lasts until the reset, so
    // the watchdog never resumes it. Anchored at the start of the line (after the CLI's ⎿ / ■ / ● gutter),
    // because an agent writing about the message mid-sentence is not the message.
    kind: 'usage_limit',
    re: /^[^\p{L}\p{N}]{0,6}(?:You(?:['’]ve| have) hit your (?:[\w-]+ ){0,2}limit\b|Claude (?:AI )?usage limit reached)/iu,
  },
  {
    kind: 'rate_limit',
    re: /\b(?:rate[ _-]?limit(?:ed|ing)?|too many requests|API Error:?\s*429|usage limit reached)\b/i,
  },
  {
    kind: 'api_error',
    re: /\bAPI Error:?\s*5\d\d\b|\boverloaded\b|\binternal server error\b|\bservice unavailable\b/i,
  },
  {
    kind: 'network',
    re: /\b(?:connection error|connection reset|connection refused|fetch failed|socket hang up|network error|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/i,
  },
];


export function matchFault(text: string | null | undefined): FaultMatch | null {
  if (!text) return null;
  const scanned = text.length > MAX_SCAN_BYTES ? text.slice(-MAX_SCAN_BYTES) : text;
  const lines = stripAnsi(scanned).split(/\r?\n/);
  // Walk backwards: the newest banner wins when a chunk holds several.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line || line.length > MAX_FAULT_LINE) continue;
    for (const { kind, re } of FAULT_PATTERNS) {
      if (re.test(line)) return { kind, line };
    }
  }
  return null;
}

interface DetectorState {
  
  carry: string;
  
  lastSig: string;
  lastAt: number;
}


const states = new Map<string, DetectorState>();


export function scanChunk(
  terminalId: string,
  chunk: string,
  now: number = Date.now(),
): FaultMatch | null {
  if (!chunk) return null;
  const prev = states.get(terminalId);
  const carry = prev?.carry ?? '';
  const text = carry + chunk;

  const match = matchFault(text);
  if (!match) {
    states.set(terminalId, {
      carry: text.slice(-CARRY_BYTES),
      lastSig: prev?.lastSig ?? '',
      lastAt: prev?.lastAt ?? 0,
    });
    return null;
  }

  const sig = `${match.kind}:${match.line}`;
  if (prev && sig === prev.lastSig && now - prev.lastAt < DEDUPE_MS) {
    // Same banner still on screen (or redrawn) — not a new fault.
    states.set(terminalId, { carry: text.slice(-CARRY_BYTES), lastSig: sig, lastAt: prev.lastAt });
    return null;
  }

  // Drop the carry on report: otherwise this same banner is re-scanned on the
  // next chunk and re-fires the moment the dedupe window lapses.
  states.set(terminalId, { carry: '', lastSig: sig, lastAt: now });
  return match;
}


export function clearFaultState(terminalId: string): void {
  states.delete(terminalId);
}


export function resetFaultStates(): void {
  states.clear();
}
