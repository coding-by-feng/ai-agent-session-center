/**
 * Where the AI popup goes (SelectionPopup): under the selection, or above it when only there is room, so it never
 * covers the text it asks about. Once a side is taken it stays: the popup grows while in use (a longer question, the
 * language list), and jumping across the selection would move the button under the pointer. Pure, so it is tested
 * without layout.
 */
export type PopupSide = 'below' | 'above';

const PAD = 8;
const GAP = 6;

export function placeSelectionPopup(
  selection: { left: number; top: number; bottom: number },
  popup: { width: number; height: number },
  viewport: { width: number; height: number },
  keep: PopupSide | null = null,
): { left: number; top: number; side: PopupSide } {
  const height = Math.min(popup.height, viewport.height - PAD * 2);
  const below = viewport.height - selection.bottom - GAP - PAD;
  const above = selection.top - GAP - PAD;
  const side = keep ?? (height > below && above > below ? 'above' : 'below');
  const wanted = side === 'above' ? selection.top - GAP - height : selection.bottom + GAP;
  const clamp = (value: number, size: number, room: number): number => Math.max(PAD, Math.min(room - size - PAD, value));
  return { side, top: clamp(wanted, height, viewport.height), left: clamp(selection.left, popup.width, viewport.width) };
}
