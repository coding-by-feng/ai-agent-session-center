/** The User Center's own small icons, drawn to one line weight. The device icons are `DeviceKindIcon`'s sizes, redrawn. */
import type { ReactNode } from 'react';
import type { DeviceKind } from '@/lib/deviceKind';

function Icon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg
      className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const LAPTOP_IN_NAME = /book|laptop/i;

export function DeviceIcon({ kind, name }: { kind: DeviceKind; name: string }) {
  if (kind === 'phone') return <Icon><rect x="7" y="2" width="10" height="20" rx="2" /><path d="M11 18.5h2" /></Icon>;
  if (kind === 'tablet') return <Icon><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M11 18h2" /></Icon>;
  if (LAPTOP_IN_NAME.test(name)) return <Icon><rect x="5" y="5" width="14" height="10" rx="1.5" /><path d="M2 19h20" /></Icon>;
  return <Icon><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></Icon>;
}

export function Chevron({ to, className }: { to: 'left' | 'right' | 'up' | 'down'; className?: string }) {
  const d = { left: 'm15 6-6 6 6 6', right: 'm9 6 6 6-6 6', up: 'm6 15 6-6 6 6', down: 'm6 9 6 6 6-6' }[to];
  return <Icon className={className}><path d={d} /></Icon>;
}

export function PersonIcon() {
  return <Icon><circle cx="12" cy="8" r="4" /><path d="M5 20c.8-3.6 3.6-5 7-5s6.2 1.4 7 5" /></Icon>;
}
