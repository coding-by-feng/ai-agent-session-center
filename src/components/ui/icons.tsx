/**
 * icons — the session panel's glyph vocabulary, in one place (AASC-11).
 *
 * One meaning, one shape: before this file each component drew its own SVGs, so
 * "kill" was a skull in a room header and the word KILL in the control bar, and
 * a near-duplicate glyph could be minted anywhere. Rules for adding one:
 *
 * - Reuse before minting. A glyph that already means something here is not
 *   borrowed for something else (the skull is "kill", nothing else).
 * - Line art in `currentColor`, no emoji: a colour glyph beside stroked
 *   monochrome icons reads as a second design system.
 * - Decorative: every icon is `aria-hidden`. The button around it carries the
 *   name (IconButton's `label`, Button's text).
 * - The doc comment says what the glyph is NOT, when a neighbour is close.
 *
 * Sizes are each glyph's own (most 12–14px); IconButton overrides the box to its
 * size scale, so a glyph's width/height only matter outside it.
 */
import type { SVGProps } from 'react';
import FileTypeIcon from '@/components/ui/FileTypeIcon';
import type { AlertLevel } from '@/lib/attention';

type IconProps = SVGProps<SVGSVGElement>;

const svg = (size: number, viewBox: string, props: IconProps) => ({
  width: size,
  height: size,
  viewBox,
  fill: 'none',
  xmlns: 'http://www.w3.org/2000/svg',
  'aria-hidden': true,
  focusable: false,
  ...props,
});

// ---- Session title actions ------------------------------------------------------

/** Pencil — rename. Not the note page (remark) or the tag (label) beside it. */
export function EditIcon(props: IconProps) {
  return (
    <svg {...svg(13, '0 0 12 12', props)}>
      <path d="M8.5 1.5l2 2L4 10l-2.5.5L2 8l6.5-6.5Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Tag — the session's label. */
export function TagIcon(props: IconProps) {
  return (
    <svg {...svg(13, '0 0 12 12', props)}>
      <path d="M1.5 1.5h4l5 5-4 4-5-5v-4Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
      <circle cx="3.6" cy="3.6" r="0.8" fill="currentColor" />
    </svg>
  );
}

/** A lined page — the progress remark. */
export function NoteIcon(props: IconProps) {
  return (
    <svg {...svg(13, '0 0 12 12', props)}>
      <path d="M2.5 1.5h7v9h-7v-9Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
      <path d="M4.2 4h3.6M4.2 6h3.6M4.2 8h2.2" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  );
}

/** Pin — session.pinned. `filled` when pinned: the state is in the glyph itself,
 *  so a pinned session reads as pinned, not as a selected tab. */
export function PinIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg {...svg(13, '0 0 12 12', props)}>
      <path
        d="M6 1.5c-1.5 0-2.6 1.1-2.6 2.5 0 1.1.7 2 1.7 2.4L6 10.5l0.9-4.1c1-.4 1.7-1.3 1.7-2.4 0-1.4-1.1-2.5-2.6-2.5Z"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
        strokeLinecap="round"
        fill={filled ? 'currentColor' : 'none'}
      />
      <circle cx="6" cy="4" r="0.9" fill={filled ? 'var(--bg-card, #fff)' : 'currentColor'} />
    </svg>
  );
}

/** Skull — kill: one session (control row) or every session in a room. The one
 *  destructive glyph here, never reused for "close" or "remove". */
export function SkullIcon(props: IconProps) {
  return (
    <svg {...svg(12, '0 0 16 16', props)}>
      <path
        d="M8 1.6c-3 0-5 2-5 4.7 0 1.6.8 2.7 1.7 3.3v1.5c0 .5.4.9.9.9h4.8c.5 0 .9-.4.9-.9v-1.5c.9-.6 1.7-1.7 1.7-3.3 0-2.7-2-4.7-5-4.7Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="6" cy="6.4" r="1.2" fill="currentColor" />
      <circle cx="10" cy="6.4" r="1.2" fill="currentColor" />
      <path d="M8 8.1l-.7 1.3h1.4L8 8.1Z" fill="currentColor" />
      <path d="M6.2 12v1.4M8 12v1.4M9.8 12v1.4" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
    </svg>
  );
}

// ---- Session toggles (control row) ----------------------------------------------

/** Speaker with a slash — mute this session's sounds. */
export function MuteIcon(props: IconProps) {
  return (
    <svg {...svg(12, '0 0 16 16', props)}>
      <path d="M2.5 6h2.3L8 3.2v9.6L4.8 10H2.5V6Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M10.5 6l3.5 4M14 6l-3.5 4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** Broadcast arcs — share this session with your other devices. Not a link or
 *  an upload arrow: nothing leaves the dashboard; other devices may see it. */
export function ShareIcon(props: IconProps) {
  return (
    <svg {...svg(12, '0 0 16 16', props)}>
      <circle cx="8" cy="9" r="1.4" fill="currentColor" />
      <path d="M5.2 11.8a4 4 0 0 1 0-5.6M10.8 6.2a4 4 0 0 1 0 5.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M3 14a7 7 0 0 1 0-10M13 4a7 7 0 0 1 0 10" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** Bell — loud alert sounds for approval and completion. */
export function AlertIcon(props: IconProps) {
  return (
    <svg {...svg(12, '0 0 16 16', props)}>
      <path d="M4 11V7a4 4 0 0 1 8 0v4l1.2 1.5H2.8L4 11Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M6.5 14a1.6 1.6 0 0 0 3 0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** A bell at five volumes — the session's alert level (Nov 25 2026, lib/attention.ts): slashed (Silent), plain
 *  (Quiet), ringing (Normal), ringing twice (Loud), filled and ringing twice (Urgent). Not the Lite Alert switch's
 *  AlertIcon, which never shows beside it (Full has no Alert switch; Lite has no levels). */
export function AlertLevelIcon({ level, ...props }: IconProps & { level: AlertLevel }) {
  const rings = level === 'normal' || level === 'loud' || level === 'urgent';
  const twice = level === 'loud' || level === 'urgent';
  return (
    <svg {...svg(12, '0 0 16 16', props)} stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.2 6a3.8 3.8 0 0 1 7.6 0c0 4.2 1.7 5.6 1.7 5.6h-11S4.2 10.2 4.2 6" fill={level === 'urgent' ? 'currentColor' : 'none'} />
      <path d="M6.9 14a1.3 1.3 0 0 0 2.2 0" />
      {rings && <path d="M2.6 1.6C1.8 2.7 1.3 4 1.3 5.5M14.7 5.5c0-1.5-.5-2.8-1.3-3.9" />}
      {twice && <path d="M3.9 3.2c-.4.6-.6 1.3-.6 2.1M12.7 5.3c0-.8-.2-1.5-.6-2.1" />}
      {level === 'silent' && <path d="M2 2l12 12" />}
    </svg>
  );
}

/** Gear — the Automation mark (lite hooks). Not the bolt (that is effort) or arrows (restart, refresh). `filled`
 *  when it is on, so the state is in the glyph itself, like Pin and Hands off beside it. */
export function AutomationIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg {...svg(12, '0 0 16 16', props)}>
      <path
        d="M12.76 6.84 L14.54 7.08 L14.54 8.92 L12.76 9.16 L12.19 10.54 L13.27 11.97 L11.97 13.27 L10.54 12.19 L9.16 12.76 L8.92 14.54 L7.08 14.54 L6.84 12.76 L5.46 12.19 L4.03 13.27 L2.73 11.97 L3.81 10.54 L3.24 9.16 L1.46 8.92 L1.46 7.08 L3.24 6.84 L3.81 5.46 L2.73 4.03 L4.03 2.73 L5.46 3.81 L6.84 3.24 L7.08 1.46 L8.92 1.46 L9.16 3.24 L10.54 3.81 L11.97 2.73 L13.27 4.03 L12.19 5.46 Z M10 8 A2 2 0 1 0 6 8 A2 2 0 1 0 10 8 Z"
        fill={filled ? 'currentColor' : 'none'}
        fillRule="evenodd"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** No-entry sign — keep centrals' hands off this session. `filled` when it is on: the state is in the glyph itself
 *  (as the pin's is), so a protected session reads as protected, not as a selected tab. A ring with a bar while off,
 *  the same disc with the bar cut out of it while on. Not the skull (kill) or the speaker with a slash (mute): the
 *  session stays, it is only closed to steering. */
export function HandsOffIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg {...svg(12, '0 0 16 16', props)}>
      {filled ? (
        <path
          fill="currentColor"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M8 1.9a6.1 6.1 0 1 0 0 12.2A6.1 6.1 0 0 0 8 1.9ZM4.9 7.2a.8.8 0 0 0 0 1.6h6.2a.8.8 0 0 0 0-1.6H4.9Z"
        />
      ) : (
        <>
          <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.3" />
          <path d="M4.9 8h6.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

/** Circular arrow — resume an ended session. Not the terminal's refresh. */
export function ResumeIcon(props: IconProps) {
  return (
    <svg {...svg(12, '0 0 16 16', props)}>
      <path d="M13 8a5 5 0 1 1-1.5-3.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M12 1.8v2.8H9.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// ---- Panel / view controls ---------------------------------------------------------

/** Sliders — the View menu (grouping, rooms shown, density, dock, maximize). */
export function ViewIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path d="M2 3.5h10M2 7h10M2 10.5h10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="4.5" cy="3.5" r="1.4" fill="var(--bg-card, #fff)" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="9.5" cy="7" r="1.4" fill="var(--bg-card, #fff)" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="6" cy="10.5" r="1.4" fill="var(--bg-card, #fff)" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

/** Down chevron — "this opens a list". Disclosure only; never "move down". */
export function ChevronDownIcon(props: IconProps) {
  return (
    <svg {...svg(10, '0 0 12 12', props)}>
      <polyline points="3 4.5 6 7.5 9 4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Tick — the checked item in a menu. */
export function CheckIcon(props: IconProps) {
  return (
    <svg {...svg(10, '0 0 12 12', props)}>
      <polyline points="2.5,6.3 5,8.8 9.5,3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Funnel — a room filter is narrowing the list. */
export function RoomFilterIcon({ active = false, ...props }: IconProps & { active?: boolean }) {
  return (
    <svg {...svg(12, '0 0 12 12', props)}>
      <path
        d="M1 2h10L7 6.5V10.5L5 9.5V6.5L1 2Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
        fill={active ? 'currentColor' : 'none'}
        fillOpacity={active ? 0.3 : 0}
      />
    </svg>
  );
}

/** A room frame: a box with its name set into the top edge, one card inside. */
export function RoomViewIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path
        d="M5 2.4H3.4a1.9 1.9 0 0 0-1.9 1.9v6.3a1.9 1.9 0 0 0 1.9 1.9h7.2a1.9 1.9 0 0 0 1.9-1.9V4.3a1.9 1.9 0 0 0-1.9-1.9H9.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <path d="M6 2.4h2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <rect x="4.2" y="6" width="5.6" height="3.6" rx="0.9" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  );
}

/** A room frame with a pin inside: the strip's built-in PINNED frame. Not
 *  PinIcon, which pins or unpins one session. */
export function PinnedFrameIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path
        d="M5 2.4H3.4a1.9 1.9 0 0 0-1.9 1.9v6.3a1.9 1.9 0 0 0 1.9 1.9h7.2a1.9 1.9 0 0 0 1.9-1.9V4.3a1.9 1.9 0 0 0-1.9-1.9H9.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <path d="M6 2.4h2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path
        d="M7 4.6c-.9 0-1.5.6-1.5 1.4 0 .6.4 1.1 1 1.4L7 10l.5-2.6c.6-.3 1-.8 1-1.4 0-.8-.6-1.4-1.5-1.4Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** A folder: the project's directory (the file tree's own glyph). */
export function ProjectViewIcon() {
  return <FileTypeIcon name="project" isDir />;
}

/** Descending bars + down arrow — the flat "most recently active first" list. */
export function ActivityViewIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path d="M1 3.5H8M1 7H6M1 10.5H4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M11 2.5V11M9.2 9.2L11 11L12.8 9.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Two-column grid — the detailed card density. */
export function DetailedModeIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <rect x="1" y="1" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8" y="1" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1" y="8" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8" y="8" width="5" height="5" rx="1" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/** Two bars — the compact card density. */
export function CompactModeIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <rect x="1" y="2" width="12" height="3" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1" y="9" width="12" height="3" rx="1" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/** One card above a row of two pills — Chips mode (Dec 23 2026): quiet sessions as chips. */
export function ChipsModeIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <rect x="1" y="2" width="12" height="4" rx="1" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1" y="9" width="5" height="3" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <rect x="8" y="9" width="5" height="3" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/** Panel with a left rail — the session bar docked on the left. */
export function DockLeftIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <rect x="1" y="1" width="12" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1" y="1" width="4.5" height="12" rx="1.5" fill="currentColor" opacity="0.85" />
    </svg>
  );
}

/** Panel with a top bar — the session bar docked on top. */
export function DockTopIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <rect x="1" y="1" width="12" height="12" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <rect x="1" y="1" width="12" height="4.5" rx="1.5" fill="currentColor" opacity="0.85" />
    </svg>
  );
}

/** Expand to corners — hide the session list for more room. */
export function MaximizeIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path
        d="M2 5V2.5A.5.5 0 0 1 2.5 2H5M9 2h2.5a.5.5 0 0 1 .5.5V5M12 9v2.5a.5.5 0 0 1-.5.5H9M5 12H2.5a.5.5 0 0 1-.5-.5V9"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Contract from corners — bring the session list back. */
export function RestoreSizeIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path
        d="M5 2v2.5a.5.5 0 0 1-.5.5H2M9 2v2.5a.5.5 0 0 0 .5.5H12M12 9H9.5a.5.5 0 0 0-.5.5V12M2 9h2.5a.5.5 0 0 1 .5.5V12"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Double chevron left — fold the left rail to a thin strip. */
export function CollapseRailIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <polyline points="8 3 4 7 8 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <polyline points="11.5 3 7.5 7 11.5 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Double chevron right — unfold the collapsed rail. */
export function ExpandRailIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <polyline points="6 3 10 7 6 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <polyline points="2.5 3 6.5 7 2.5 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Plus — start a new session. */
export function NewSessionIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path d="M7 2.5v9M2.5 7h9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** A centred bar — minimize the session panel to its chip. Not "remove". Centred on
 *  y=7 like the rest of the rail header's glyphs (+, folder, «), or it sits low. */
export function MinimizeIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path d="M3 7h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** A checklist — open the AGENDA tab (Dec 5 2026): two ticked rows and an open one. */
export function AgendaIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path d="M2 3.5l1 1 1.8-2M2 7.5l1 1 1.8-2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="2" y="10" width="2.6" height="2.6" rx="0.6" stroke="currentColor" strokeWidth="1.2" />
      <path d="M7 3.5h5M7 7.5h5M7 11.3h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

// ---- Phone navigation (AASC-18) ------------------------------------------------------

/** Magnifier — search every session's prompts, replies and tool calls. */
export function SearchIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <circle cx="6" cy="6" r="3.8" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8.9 8.9l3 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** Two arrows chasing round — fetch the session list again (the phone's pull to
 *  refresh, as a button). Not ResumeIcon's single arrow (resume a session) or the
 *  terminal's replay. */
export function RefreshListIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path d="M11.6 5.6A4.8 4.8 0 0 0 3 4.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M3 1.9v2.6h2.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.4 8.4A4.8 4.8 0 0 0 11 9.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M11 12.1V9.5H8.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A cloud outline — the AASC Cloud account (RESOURCES' account button). Not a sync state: the
 *  Library's cloud-state marks are CloudStateGlyph. */
export function CloudAccountIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path
        d="M4 11h6.2a2.6 2.6 0 0 0 .3-5.2A3.6 3.6 0 0 0 3.6 6.4 2.3 2.3 0 0 0 4 11Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Three stacked cards — the phone's session drawer (the list of sessions).
 *  Not the queue badge's three bare lines. */
export function SessionListIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <rect x="2" y="2" width="10" height="3" rx="1" stroke="currentColor" strokeWidth="1.2" />
      <rect x="2" y="6.5" width="10" height="3" rx="1" stroke="currentColor" strokeWidth="1.2" />
      <path d="M2.5 12h9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** Single chevron left — the previous session in the list. Not the rail's double chevron. */
export function PrevSessionIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <polyline points="8.5 3 4.5 7 8.5 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Single chevron right — the next session in the list. */
export function NextSessionIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <polyline points="5.5 3 9.5 7 5.5 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Three dots — more actions for one row (label, remark, fork, clone). */
export function MoreActionsIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)} fill="currentColor">
      <circle cx="3" cy="7" r="1.3" />
      <circle cx="7" cy="7" r="1.3" />
      <circle cx="11" cy="7" r="1.3" />
    </svg>
  );
}

// ---- Session strip (room frames, cards) ----------------------------------------------

/** Six-dot grip — drag to reorder a room. Visual only; the hit box is the span. */
export function RoomDragHandleIcon(props: IconProps) {
  return (
    <svg {...svg(8, '0 0 8 12', props)} width={8} height={12} fill="currentColor">
      <circle cx="2" cy="2" r="1.1" />
      <circle cx="6" cy="2" r="1.1" />
      <circle cx="2" cy="6" r="1.1" />
      <circle cx="6" cy="6" r="1.1" />
      <circle cx="2" cy="10" r="1.1" />
      <circle cx="6" cy="10" r="1.1" />
    </svg>
  );
}

/** Up arrow WITH A SHAFT — move a room one slot earlier. The shaft is the point:
 *  a bare chevron is the collapse toggle's glyph family (disclosure), and two
 *  look-alike chevrons two slots apart did different things. */
export function MoveRoomUpIcon(props: IconProps) {
  return (
    <svg {...svg(10, '0 0 12 12', props)}>
      <path d="M6 10.2V2.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <polyline points="2.7 5.7 6 2.4 9.3 5.7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Down arrow WITH A SHAFT — move a room one slot later (see MoveRoomUpIcon). */
export function MoveRoomDownIcon(props: IconProps) {
  return (
    <svg {...svg(10, '0 0 12 12', props)}>
      <path d="M6 1.8V9.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <polyline points="2.7 6.3 6 9.6 9.3 6.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// ---- Prompt queue ------------------------------------------------------------------

/** Arrow to the right — hand a queued prompt to another session. Not a step up or down in the list (MoveRoomUpIcon). */
export function MoveToSessionIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 24 24', props)} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

/** Six-dot grip — drag a queued prompt to a new place: the session's queue (desktop and the
 *  phone's Info → Queue) and the phone's Queue tab, so the two never differ. The dots of
 *  RoomDragHandleIcon, drawn taller for a prompt row. Visual only; the hit box is its own. */
export function QueueGripIcon(props: IconProps) {
  return (
    <svg {...svg(8, '0 0 8 14', props)} width={8} height={14} fill="currentColor">
      <circle cx="2" cy="2" r="1" />
      <circle cx="6" cy="2" r="1" />
      <circle cx="2" cy="7" r="1" />
      <circle cx="6" cy="7" r="1" />
      <circle cx="2" cy="12" r="1" />
      <circle cx="6" cy="12" r="1" />
    </svg>
  );
}

/** Return arrow — Auto-Enter: a queued prompt is submitted, not only typed. Not Auto-send's plane. */
export function AutoEnterIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 24 24', props)} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="9 10 4 15 9 20" />
      <path d="M20 4v7a4 4 0 0 1-4 4H4" />
    </svg>
  );
}

/** Paper plane — Auto-send: the queue sends when the session is free. Not Auto-Enter's arrow. */
export function AutoSendIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 24 24', props)} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

/** Stacked list — a session has queued prompts (beside the count). */
export function QueueBadgeIcon(props: IconProps) {
  return (
    <svg {...svg(9, '0 0 24 24', props)} stroke="currentColor" strokeWidth="3" strokeLinecap="round">
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="18" x2="20" y2="18" />
    </svg>
  );
}

/** Terminal window with a prompt — open a session's TERMINAL tab (Dec 24 2026: the calls focus panel). Not the
 *  chat bubble or the eye (peek). */
export function TerminalIcon(props: IconProps) {
  return (
    <svg {...svg(13, '0 0 24 24', props)}>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" stroke="currentColor" strokeWidth="2" />
      <path d="M7 10l3 2.5L7 15M12.5 15H17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Phone handset — a voice call (Dec 9 2026: the LIVE card's and the header's 📞). Filled while that call is live. */
export function PhoneIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg {...svg(13, '0 0 24 24', props)}>
      <path
        d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ---- View-tab toolbars (Dec 11 2026: replaced the ♡ ☑ ★ ☆ ⟳ 🕐 🔖 text characters) --------

/** Heart — a favourite (RESOURCES skills, projects, the Favourites filter). Filled when on.
 *  Not "saved to history" in the queue: that is StarIcon. */
export function HeartIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg {...svg(13, '0 0 14 14', props)}>
      <path
        d="M7 12s-4.8-2.9-4.8-6.3A2.6 2.6 0 0 1 7 4.1a2.6 2.6 0 0 1 4.8 1.6C11.8 9.1 7 12 7 12Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
        fill={filled ? 'currentColor' : 'none'}
      />
    </svg>
  );
}

/** Star — a queued prompt saved to history, so other sessions can reuse it. Filled when saved.
 *  Not a favourite resource (HeartIcon) and not a pinned session (PinIcon). */
export function StarIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg {...svg(13, '0 0 14 14', props)}>
      <path
        d="M7 1.8l1.6 3.3 3.6.5-2.6 2.5.6 3.6L7 10l-3.2 1.7.6-3.6-2.6-2.5 3.6-.5L7 1.8Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
        fill={filled ? 'currentColor' : 'none'}
      />
    </svg>
  );
}

/** Speech bubble — ask the built-in Agenda session (AGENDA's Ask Agenda). Not the AGENDA tab
 *  itself: that is AgendaIcon's checklist. */
export function AskIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path
        d="M2.3 3.6c0-.8.6-1.4 1.4-1.4h6.6c.8 0 1.4.6 1.4 1.4v4.6c0 .8-.6 1.4-1.4 1.4H6.2L3.6 11.7V9.6h0c-.7 0-1.3-.6-1.3-1.4V3.6Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M5 5.9h4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** Arrow to a bar — a queue item that fires once. Not "send now". */
export function OnceIcon(props: IconProps) {
  return (
    <svg {...svg(13, '0 0 14 14', props)}>
      <path d="M2 7h7.5M7 4.3 9.7 7 7 9.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 3v8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** Two chasing arrows in a circle — a looping queue item. Not RefreshListIcon (rescan a list). */
export function LoopIcon(props: IconProps) {
  return (
    <svg {...svg(13, '0 0 14 14', props)}>
      <path d="M11.5 7A4.5 4.5 0 0 1 3.6 9.9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M2.5 7a4.5 4.5 0 0 1 7.9-2.9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M10.6 1.9v2.4H8.2M3.4 12.1V9.7h2.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Clock face — a scheduled queue item, or waiting on time. Not PlanUsageChip's reset clock. */
export function ClockIcon(props: IconProps) {
  return (
    <svg {...svg(13, '0 0 14 14', props)}>
      <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M7 4.2V7l1.9 1.3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Two bars — paused automation. */
export function PauseIcon(props: IconProps) {
  return (
    <svg {...svg(12, '0 0 14 14', props)}>
      <path d="M5 3v8M9 3v8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Three stacked layers — skill suites (RESOURCES). */
export function SuitesIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <path d="M7 2 12 4.5 7 7 2 4.5 7 2Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M2 7l5 2.5L12 7M2 9.5 7 12l5-2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Ticked box beside lines — choose several queued prompts (QUEUE's Select, Dec 14 2026). */
export function SelectItemsIcon(props: IconProps) {
  return (
    <svg {...svg(14, '0 0 14 14', props)}>
      <rect x="1.5" y="2" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.2" fill="none" />
      <path d="M2.6 4.3l1 1 1.6-1.9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <rect x="1.5" y="8" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.2" fill="none" />
      <path d="M8 4.2h4.5M8 10.2h4.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** Two lines joining into one — merge the selected queued prompts into one (Dec 14 2026). */
export function MergeIcon(props: IconProps) {
  return (
    <svg {...svg(13, '0 0 14 14', props)}>
      <path
        d="M3 1.5v2.5c0 2 4 2.5 4 5v3.5M11 1.5v2.5c0 2-4 2.5-4 5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <path d="M5 10.6L7 12.6l2-2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}
