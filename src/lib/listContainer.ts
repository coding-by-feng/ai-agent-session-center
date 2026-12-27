/**
 * Where the list is drawn: inside the modal dialog that holds the field, else <body> so no scroller clips it.
 * Portaled to <body> from an aria-modal dialog, opening this list killed the renderer whenever accessibility was
 * on: a fatal Chromium 132 check, ax_object.cc:3471 (crashes Oct 27, Oct 29, Nov 2 2026). Why this list is not
 * known: the prompt picker and the chain menus are portaled the same way and take focus there too, and they don't
 * crash (packaged, complete and basic, Nov 3 2026). The list is `position: fixed`, so the dialog needs no transform
 * or filter.
 */
export function listContainer(field: Element | null): HTMLElement {
  return field?.closest<HTMLElement>('[aria-modal="true"]') ?? document.body;
}
