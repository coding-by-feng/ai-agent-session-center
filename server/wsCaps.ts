// wsCaps.ts — what a device says it understands beyond the original socket protocol (Nov 2026).
//
// It rides on the socket URL (`?caps=patch,bin`), like the device's id: the snapshot is sent inside the
// connection handler, so a later message would arrive too late to shape it. A device that names nothing
// (an older page, a Client edition with its own UI, the `aasc` client) is sent what it always was.
//
//   patch — a session update may arrive as only what changed (sessionWire.ts)
//   bin   — terminal output may arrive as a binary frame instead of base64 in JSON (terminalFrame.ts)
export const KNOWN_CAPS: ReadonlySet<string> = new Set(['patch', 'bin']);

/** Longer than any honest list: such a value is ignored whole. */
const MAX_CAPS_LENGTH = 64;

export function capsOf(params: URLSearchParams): string[] {
  const raw = params.get('caps') ?? '';
  if (raw === '' || raw.length > MAX_CAPS_LENGTH) return [];
  return [...new Set(raw.split(',').filter((name) => KNOWN_CAPS.has(name)))];
}
