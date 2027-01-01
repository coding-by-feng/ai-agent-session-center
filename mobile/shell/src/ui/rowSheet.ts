// rowSheet.ts — edit one "Not sent yet" row (Jan 2 2027). Drawn into <body> like the ＋ Add sheet: the call screen is
// redrawn every second, which would take the caret (and a Chinese IME's composition) out of a box on it.
import { ROW_TEXT_MAX } from '../saidRows.js';
import { h } from './dom.js';

export interface RowSheet {
  close(): void;
}

export function openRowSheet(text: string, handlers: { save(text: string): void; onClosed(): void }): RowSheet {
  let open = true;
  const box = h('textarea', { class: 'call-row-box', attrs: { rows: 5, maxlength: ROW_TEXT_MAX, 'aria-label': 'What to send' } });
  box.value = text;
  const save = h('button', {
    class: 'btn btn-primary', attrs: { type: 'button' },
    on: { click: () => { const words = box.value.trim(); close(); if (words) handlers.save(words); } },
  }, 'Save');
  box.addEventListener('input', () => { save.disabled = box.value.trim() === ''; });
  const cancel = h('button', { class: 'btn btn-quiet', attrs: { type: 'button' }, on: { click: () => close() } }, 'Cancel');

  const panel = h('section', { class: 'call-sheet', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'row-sheet-title', tabindex: -1 } },
    h('header', { class: 'call-sheet-head' }, h('h2', { class: 'call-sheet-title', attrs: { id: 'row-sheet-title' } }, 'Edit'), cancel),
    h('div', { class: 'call-sheet-body' }, box, save));
  const layer = h('div', { class: 'call-sheet-layer', on: { pointerdown: (e) => { if (e.target === layer) close(); } } }, panel);

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      // Keep Tab inside the sheet.
      const first = cancel;
      const last = save.disabled ? box : save;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }

  function close(): void {
    if (!open) return;
    open = false;
    document.removeEventListener('keydown', onKey, true);
    layer.remove();
    handlers.onClosed();
  }

  document.addEventListener('keydown', onKey, true);
  document.body.append(layer);
  box.focus();
  return { close };
}
