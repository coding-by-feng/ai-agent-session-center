// hiddenInput.js — what a raw-mode password prompt does with the keys it gets (set-password, setup wizard).
// A paste arrives as one piece of several characters, often with a line break at its end: read whole, that break
// became part of the password, and no sign-in page can type it (Jan 2 2027).

/**
 * Applies `chunk` to what was typed so far.
 * @param {string} typed
 * @param {string} chunk
 * @returns {{ typed: string, done: boolean, cancelled: boolean }}
 */
export function typeHidden(typed, chunk) {
  let value = typed;
  // Arrow keys and the marks a terminal puts round a paste: nobody means them as part of a password.
  // eslint-disable-next-line no-control-regex
  for (const c of chunk.replace(/\u001b(?:\[[0-9;?]*[ -/]*[@-~]|O[A-Z])/g, '')) {
    if (c === '\n' || c === '\r' || c === '\u0004') return { typed: value, done: true, cancelled: false };
    if (c === '\u0003') return { typed: value, done: false, cancelled: true };
    if (c === '\u007f' || c === '\b') value = [...value].slice(0, -1).join('');
    else value += c;
  }
  return { typed: value, done: false, cancelled: false };
}
