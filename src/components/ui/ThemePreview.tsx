import type { ThemeName } from '@/stores/settingsStore';
import { phonePalette, phoneTerminalTheme } from '@/lib/chat/phoneThemes';

/** A preview always uses the candidate palette, never the active theme or the user's terminal override. */
export default function ThemePreview({ name, className }: { name: ThemeName; className: string }) {
  const p = phonePalette(name);
  const term = phoneTerminalTheme(name);
  const radius = name === 'blueprint' || name === 'classic-mono' ? 0 : 3;
  return (
    <svg className={className} viewBox="0 0 112 56" data-swatch={name} aria-hidden="true">
      <rect width="112" height="56" fill={p.bg} />
      <rect width="112" height="11" fill={p.surfaceRaised} />
      <path d="M5 6H21" stroke={p.accent} strokeWidth="3" />
      <path d="M28 6H41M47 6H60" stroke={p.textSecondary} strokeWidth="2" />
      <rect x="5" y="16" width="33" height="34" rx={radius} fill={p.surface} stroke={p.accent} />
      <circle cx="12" cy="25" r="2" fill={p.statusApproval} />
      <path d="M18 25H32M10 33H31M10 40H26" stroke={p.text} strokeWidth="2" />
      <rect
        x="43"
        y="16"
        width="64"
        height="34"
        rx={radius}
        fill={term.background}
        stroke={p.textTertiary}
      />
      <path d="M49 22L53 25L49 28M57 25H78" fill="none" stroke={term.foreground} strokeWidth="2" />
      <path d="M49 33H91" stroke={term.green} strokeWidth="2" />
      <path d="M49 41H62" stroke={term.cursor} strokeWidth="3" />
    </svg>
  );
}
