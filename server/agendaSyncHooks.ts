// agendaSyncHooks.ts — where the agenda routes tell cloud sync about a write (Dec 8 2026). The sync engine
// (cloud/agendaSync.ts) registers itself at startup; with none (no cloud storage, a test), every call is a no-op.
// A sync fault never fails the write that triggered it.
import log from './logger.js';

export interface AgendaSyncSink {
  noteWrite(id: string): void;
  noteDelete(id: string): void;
}

let sink: AgendaSyncSink | null = null;

export function setAgendaSyncSink(next: AgendaSyncSink | null): void {
  sink = next;
}

export function noteAgendaWrite(id: string): void {
  try {
    sink?.noteWrite(id);
  } catch (err) {
    log.warn('agenda-sync', `Write not queued for sync: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function noteAgendaDelete(id: string): void {
  try {
    sink?.noteDelete(id);
  } catch (err) {
    log.warn('agenda-sync', `Delete not queued for sync: ${err instanceof Error ? err.message : String(err)}`);
  }
}
