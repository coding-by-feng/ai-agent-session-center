/**
 * agendaCards — keyboard focus among the cards on the AGENDA board. Cards are
 * found in the page: their order is whatever the groups and the grid made it.
 */
const OPEN_SELECTOR = '[data-agenda-open]';

function openButtons(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-testid="agenda-view"] ${OPEN_SELECTOR}`)];
}

export function focusCard(taskId: string): void {
  openButtons().find((b) => b.closest<HTMLElement>('[data-task-id]')?.dataset.taskId === taskId)?.focus();
}

/** Call while the card is still there: focus goes to the next one, else the previous, else the new-task box. */
export function focusAfterRemoval(taskId: string): void {
  const all = openButtons();
  const at = all.findIndex((b) => b.closest<HTMLElement>('[data-task-id]')?.dataset.taskId === taskId);
  const next = all[at + 1] ?? all[at - 1] ?? document.querySelector<HTMLElement>('[data-agenda-add]');
  next?.focus();
}

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

/** Left and right follow the order; up and down go to the nearest card of the next row. */
/** False when there is nowhere to go, so the key can scroll. */
export function moveCardFocus(key: ArrowKey): boolean {
  const before = document.activeElement;
  step(key);
  return document.activeElement !== before;
}

function step(key: ArrowKey): void {
  const all = openButtons();
  const at = all.findIndex((b) => b.closest('[data-task-id]')?.contains(document.activeElement));
  if (at < 0) {
    all[0]?.focus();
    return;
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    all[at + (key === 'ArrowRight' ? 1 : -1)]?.focus();
    return;
  }
  const here = all[at].getBoundingClientRect();
  const sign = key === 'ArrowDown' ? 1 : -1;
  const rows = all
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter(({ rect }) => sign * (rect.top - here.top) > 1);
  const nearest = Math.min(...rows.map(({ rect }) => Math.abs(rect.top - here.top)));
  const row = rows.filter(({ rect }) => Math.abs(Math.abs(rect.top - here.top) - nearest) < 2);
  row.sort((a, b) => Math.abs(a.rect.left - here.left) - Math.abs(b.rect.left - here.left))[0]?.el.focus();
}
