/**
 * agendaCards — keyboard focus among the cards on the AGENDA board. Cards are
 * found in the page: their order is whatever the groups and the grid made it.
 */
const OPEN_SELECTOR = '[data-agenda-open]';

function openButtons(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-testid="agenda-view"] ${OPEN_SELECTOR}`)];
}

/** `part`: something else in the card to focus (the board's ⠿ after a keyboard move). */
export function focusCard(taskId: string, part?: string): void {
  const open = openButtons().find((b) => b.closest<HTMLElement>('[data-task-id]')?.dataset.taskId === taskId);
  (part ? open?.closest('[data-task-id]')?.querySelector<HTMLElement>(part) ?? open : open)?.focus();
}

/** A subtask's row in a board card may stay after the change (it only shows less when finished): move only if it has gone. */
function focusAfterRow(row: HTMLElement): void {
  const beside = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector<HTMLElement>('[data-subtask-open]');
  const card = row.closest('[data-task-id]')?.querySelector<HTMLElement>(OPEN_SELECTOR);
  requestAnimationFrame(() => {
    if (!row.isConnected) (beside?.isConnected ? beside : card)?.focus();
  });
}

/**
 * Call while the card is still there: focus goes to the next one, else the previous, else the new-task box. For a subtask
 * drawn inside a board card: its neighbour there, else that card, once its row has gone.
 */
export function focusAfterRemoval(taskId: string): void {
  const row = [...document.querySelectorAll<HTMLElement>('[data-testid="agenda-view"] [data-subtask-id]')].find((el) => el.dataset.subtaskId === taskId);
  if (row) {
    focusAfterRow(row);
    return;
  }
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
  const column = all[at].closest<HTMLElement>('[data-agenda-column]');
  if (column) {
    stepOnBoard(key, all, at, column);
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

/** The board (Dec 29 2026): up and down stay in the column; left and right go to the level card of the next one that has any. */
function stepOnBoard(key: ArrowKey, all: HTMLElement[], at: number, column: HTMLElement): void {
  const inColumn = (el: Element | null) => all.filter((b) => b.closest('[data-agenda-column]') === el);
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const mine = inColumn(column);
    mine[mine.indexOf(all[at]) + (key === 'ArrowDown' ? 1 : -1)]?.focus();
    return;
  }
  const columns = [...document.querySelectorAll('[data-testid="agenda-view"] [data-agenda-column]')];
  const step = key === 'ArrowRight' ? 1 : -1;
  const top = all[at].getBoundingClientRect().top;
  for (let i = columns.indexOf(column) + step; i >= 0 && i < columns.length; i += step) {
    const cards = inColumn(columns[i]);
    if (cards.length === 0) continue;
    const gap = (b: HTMLElement) => Math.abs(b.getBoundingClientRect().top - top);
    cards.reduce((best, b) => (gap(b) < gap(best) ? b : best)).focus();
    return;
  }
}
