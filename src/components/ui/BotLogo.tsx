/**
 * BotLogo — the AASC robot's head, as in static/favicon.svg without its blue square (Dec 29 2026): the boot mark, the
 * minimized call button and the calls pages. In the logo's own colours, which read on light and dark themes alike.
 */
export default function BotLogo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="1.5 1 29 27.6" fill="none" aria-hidden="true" focusable="false">
      <path d="M16 9V6" stroke="#29d3fa" strokeWidth="1.6" />
      <circle cx="16" cy="4.6" r="2.4" fill="#ff9412" />
      <rect x="2.4" y="13.4" width="4.6" height="8" rx="2" fill="#ff9412" />
      <rect x="25" y="13.4" width="4.6" height="8" rx="2" fill="#ff9412" />
      <rect x="4.8" y="8" width="22.4" height="19.4" rx="7.2" fill="#29d3fa" />
      <rect x="7.6" y="11.6" width="16.8" height="12" rx="4" fill="#0b1830" />
      <rect x="11" y="14" width="2.7" height="4.4" rx="1.35" fill="#fff" />
      <rect x="18.3" y="14" width="2.7" height="4.4" rx="1.35" fill="#fff" />
      <path d="M13.4 20Q16 22.3 18.6 20" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}
