/**
 * BotLogo — the AASC bot, the robot of static/favicon.svg (Dec 3 2026): the minimized call button and the boot mark.
 * Drawn inline in the theme's colours rather than the favicon file, whose fixed dark square would sit on light themes.
 */
export default function BotLogo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="4 3 24 26" fill="none" aria-hidden="true" focusable="false">
      {/* Head, eyes, smile, antenna: the accent colour */}
      <g stroke="var(--accent-cyan, #00e5ff)" strokeLinecap="round">
        <circle cx="16" cy="13" r="7" strokeWidth="2" />
        <path d="M13 16 Q16 19 19 16" strokeWidth="1.2" />
        <line x1="16" y1="7" x2="16" y2="5.5" strokeWidth="1.5" />
      </g>
      <g fill="var(--accent-cyan, #00e5ff)">
        <circle cx="13.5" cy="12" r="1.5" />
        <circle cx="18.5" cy="12" r="1.5" />
        <rect x="14.5" y="3.5" width="3" height="3" rx="1" />
      </g>
      {/* Keyboard: the orange of the logo */}
      <g stroke="var(--accent-orange, #ff9100)" strokeLinecap="round">
        <rect x="9" y="22" width="14" height="6" rx="2" strokeWidth="1.5" />
        <line x1="12" y1="24" x2="12" y2="26" strokeWidth="1" />
        <line x1="16" y1="24" x2="16" y2="26" strokeWidth="1" />
        <line x1="20" y1="24" x2="20" y2="26" strokeWidth="1" />
      </g>
    </svg>
  );
}
