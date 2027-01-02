/**
 * Sends typed keys at once, and groups them when they come faster than a person types: a text expander, a dictation
 * app, a barcode scanner. The server closes a connection that sends over 100 messages a second, and the text typed
 * after that was lost without a word (Jan 2 2027).
 */

/** At most one message in this time, so about 80 a second. Nobody's own typing is ever held back by it. */
export const KEY_GAP_MS = 12;

// eslint-disable-next-line no-control-regex
const TEXT = /^[^\u0000-\u001f\u007f]+$/;
// eslint-disable-next-line no-control-regex
const MOUSE = /^(?:\u001b\[<[\d;]+[Mm])+$/;

/** May `b` travel in `a`'s message? Enter and Esc stay alone: an agent reads "text + Enter" in one piece as a paste. */
function joins(a: string, b: string): boolean {
  return (TEXT.test(a) && TEXT.test(b)) || (MOUSE.test(a) && MOUSE.test(b));
}

export interface KeyBurst {
  push: (data: string) => void;
  /** Sends what still waits, now: the terminal is going away. */
  flush: () => void;
}

export function createKeyBurst(send: (data: string) => void): KeyBurst {
  let waiting: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const next = (): void => {
    timer = null;
    const [first, ...rest] = waiting;
    if (first === undefined) return;
    waiting = rest;
    send(first);
    timer = setTimeout(next, KEY_GAP_MS);
  };

  return {
    push: (data) => {
      if (timer === null) {
        send(data);
        timer = setTimeout(next, KEY_GAP_MS);
        return;
      }
      const last = waiting.at(-1);
      waiting = last !== undefined && joins(last, data) ? [...waiting.slice(0, -1), last + data] : [...waiting, data];
    },
    flush: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      const all = waiting;
      waiting = [];
      all.forEach(send);
    },
  };
}
