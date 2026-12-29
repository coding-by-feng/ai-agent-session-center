/**
 * Terminals whose session is about to be told to go on after a restart. Their queue waits meanwhile (queueRunner.ts), or
 * the next queued prompt would start on work that never finished. Import-free: both sides read it.
 */
const held = new Set<string>();

export const holdForContinue = (terminalId: string): void => { held.add(terminalId); };
export const releaseContinue = (terminalId: string): void => { held.delete(terminalId); };
export const isContinuing = (terminalId: string): boolean => held.has(terminalId);
