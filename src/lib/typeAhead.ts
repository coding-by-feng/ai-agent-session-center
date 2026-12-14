/**
 * typeAhead — holds the keys typed while a key bound for the terminal is still on its way (Dec 5 2026).
 *
 * Typing on the Formatted view's chat sends that key to the terminal, but for a Claude terminal only after the
 * composer's draft has been written into the ❯ box (readerInputSync, async). xterm has focus by then, so the
 * keys typed in between used to reach the PTY first ("typed" arrived as "ypedt"). While held, they are
 * collected here instead and go out right after the first key, in the order typed.
 */

/** What a keydown would have typed into a terminal, or null for keys left to the page (shortcuts, arrows). */
export function terminalInputOf(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing'>): string | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return null;
  if (e.key.length === 1) return e.key;
  switch (e.key) {
    case 'Enter': return '\r';
    case 'Backspace': return '\x7f';
    case 'Tab': return '\t';
    case 'Escape': return '\x1b';
    default: return null;
  }
}

export interface TypeAheadHold {
  /** Stops holding and returns what was typed meanwhile. Later calls return ''. */
  release(): string;
}

/** Collects keydowns on `target` (capture phase, so nothing else sees them) until released. */
export function holdTypeAhead(target: Pick<Window, 'addEventListener' | 'removeEventListener'>): TypeAheadHold {
  let held = '';
  let open = true;
  const onKey = (e: KeyboardEvent) => {
    const input = terminalInputOf(e);
    if (input === null) return;
    e.preventDefault();
    e.stopPropagation();
    held += input;
  };
  target.addEventListener('keydown', onKey, true);
  return {
    release() {
      if (!open) return '';
      open = false;
      target.removeEventListener('keydown', onKey, true);
      const out = held;
      held = '';
      return out;
    },
  };
}
