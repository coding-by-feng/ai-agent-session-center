/** Glyphs only AGENDA uses, drawn like components/ui/icons. */
import type { ReactNode } from 'react';

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export function FocusIcon({ filled = false }: { filled?: boolean }) {
  return (
    <Glyph>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4" fill={filled ? 'currentColor' : 'none'} />
    </Glyph>
  );
}

/** ◉◉ Superfocus (Dec 15 2026): Focus's rings with a third, tight centre. */
export function SuperfocusIcon() {
  return (
    <Glyph>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5.5" />
      <circle cx="12" cy="12" r="2" fill="currentColor" />
    </Glyph>
  );
}

/** ▶ In progress: off (Dec 8 2026). */
export function StartIcon() {
  return <Glyph><path d="M8 5.5v13l10-6.5z" /></Glyph>;
}

/** ⏸ In progress: on, press to stop. */
export function StopIcon() {
  return <Glyph><path d="M9 6v12M15 6v12" /></Glyph>;
}

/** → / ← Move to the next or previous column of the board (Dec 29 2026). */
export function NextColumnIcon() {
  return <Glyph><path d="M5 12h14M13 6l6 6-6 6" /></Glyph>;
}

export function PreviousColumnIcon() {
  return <Glyph><path d="M19 12H5M11 6l-6 6 6 6" /></Glyph>;
}

/** ✓ Shipped. */
export function ShipIcon() {
  return <Glyph><path d="M5 12.5l4.5 4.5L19 7" /></Glyph>;
}

/** ⠿ The drag handle. */
export function GripIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {[7, 12, 17].map((y) => [9, 15].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" />))}
    </svg>
  );
}

export function QueueInIcon() {
  return <Glyph><path d="M3 12h12M11 7l5 5-5 5M20 5v14" /></Glyph>;
}

export function PlusIcon() {
  return <Glyph><path d="M12 5v14M5 12h14" /></Glyph>;
}

export function CardsIcon() {
  return <Glyph><rect x="4" y="4" width="6" height="6" /><rect x="14" y="4" width="6" height="6" /><rect x="4" y="14" width="6" height="6" /><rect x="14" y="14" width="6" height="6" /></Glyph>;
}

export function ListIcon() {
  return <Glyph><path d="M4 6h16M4 12h16M4 18h16" /></Glyph>;
}

/** ↳+ Add subtask (Dec 19 2026): an elbow down into a plus. */
export function SubtaskIcon() {
  return (
    <Glyph>
      <path d="M5 4v7a3 3 0 0 0 3 3h5" />
      <path d="M17 11v6" />
      <path d="M14 14h6" />
    </Glyph>
  );
}
