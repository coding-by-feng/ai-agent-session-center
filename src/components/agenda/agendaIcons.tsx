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
