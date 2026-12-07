/**
 * useTerminalDraft — what the user typed in Claude's ❯ box, offered by the queue box (Dec 4 2026: "anything
 * I typed on the terminal should be suggested in the queue input"). Read only while `box` has focus and
 * `active` holds (the box is empty): on focus, then every POLL_MS. Each read renders the terminal's whole
 * replay ring on the Mac, so nothing is read while the user is elsewhere.
 */
import { useEffect, useState } from 'react';
import { peekTerminalInput } from '@/lib/takeTerminalInput';

export const TERMINAL_DRAFT_POLL_MS = 2500;

export function useTerminalDraft(terminalId: string | null, box: HTMLTextAreaElement | null, active: boolean): string {
  const [found, setFound] = useState<{ terminalId: string; text: string } | null>(null);

  useEffect(() => {
    if (!terminalId || !box || !active) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let alive = true;
    const read = async () => {
      timer = null;
      const text = await peekTerminalInput(terminalId);
      if (!alive) return;
      setFound({ terminalId, text });
      if (document.activeElement === box) timer = setTimeout(read, TERMINAL_DRAFT_POLL_MS);
    };
    const onFocus = () => {
      if (!timer) void read();
    };
    const onBlur = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    box.addEventListener('focus', onFocus);
    box.addEventListener('blur', onBlur);
    if (document.activeElement === box) void read();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      box.removeEventListener('focus', onFocus);
      box.removeEventListener('blur', onBlur);
    };
  }, [terminalId, box, active]);

  return active && found?.terminalId === terminalId ? found.text : '';
}
