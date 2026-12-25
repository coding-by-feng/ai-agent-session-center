/**
 * @module centralName
 * The name of a global central (server/mcp): several run at once, and the name is how a person, a worker and another
 * central tell them apart. The form, the server's mint and everything that shows one read these rules, so what the
 * form accepts is what the server keeps.
 *
 * A name is typed into other sessions' terminals (the task envelope) and shown on cards and confirmations, so it is
 * plain text: letters, digits, spaces and a few marks, never a quote, a bracket, a star or an invisible character.
 */

export const CENTRAL_NAME_MAX = 40;
/** The name of a global central nobody named (the Lite form has no field). */
export const DEFAULT_CENTRAL_NAME = 'Global';

const PLAIN = /^(?!.*\p{DI})[\p{L}\p{N}][\p{L}\p{M}\p{N} ._&+,()-]*$/u;

/** One spelling of what was typed: composed characters, single spaces, no padding. */
const tidy = (text: string): string => text.normalize('NFC').replace(/\s+/gu, ' ').trim();

/** The name as it is kept, or null when it is none. */
export function centralName(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const name = tidy(text);
  return name.length <= CENTRAL_NAME_MAX && PLAIN.test(name) ? name : null;
}

/** The text's whole characters within `max` code units, trimmed: never half of one. */
function cutTo(text: string, max: number): string {
  const chars = [...text];
  while (chars.join('').length > max) chars.pop();
  return chars.join('').trim();
}

/** The nearest name to any text (a card's title): what a name cannot hold is dropped. Null when nothing is left. */
export function centralNameFrom(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const plain = tidy(text.normalize('NFC').replace(/\p{DI}/gu, '').replace(/[^\p{L}\p{M}\p{N} ._&+,()-]/gu, ' ')).replace(/^[^\p{L}\p{N}]+/u, '');
  return centralName(cutTo(plain, CENTRAL_NAME_MAX));
}

/** A numbered name AASC gave ("Global 2"), not one a person typed. */
export const isNumberedGlobalName = (name: string): boolean => /^global \d+$/.test(centralNameKey(name));

/** What two names share when they are the same name. */
export const centralNameKey = (name: string): string => tidy(name).normalize('NFKC').toLowerCase();

/** `name`, or `name 2`, `name 3`… when it is taken; never longer than a name may be. */
export function freeCentralName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(centralNameKey(name))) return name;
  for (let n = 2; ; n += 1) {
    const tail = ` ${n}`;
    const next = `${cutTo(name, CENTRAL_NAME_MAX - tail.length)}${tail}`;
    if (!taken.has(centralNameKey(next))) return next;
  }
}

/**
 * The name another Global central gets (Dec 16 2026): "Global 2", "Global 3"…, the first no central holds. Plain
 * "Global" counts as taken, so the extras read as a numbered set beside the built-in seat's "Global Central".
 */
export function nextGlobalName(names: readonly (string | null | undefined)[]): string {
  const held = names.filter((n): n is string => typeof n === 'string').map(centralNameKey);
  return freeCentralName(DEFAULT_CENTRAL_NAME, new Set([centralNameKey(DEFAULT_CENTRAL_NAME), ...held]));
}
