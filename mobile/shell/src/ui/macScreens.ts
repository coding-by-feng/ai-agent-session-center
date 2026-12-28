// macScreens.ts — Your computers (was Your Macs until Nov 27 2026, when it also became the switcher), and one
// computer's settings (home network, unpair) (AASC-17).
import { needsYou, type MacSessions } from '../allSessions.js';
import type { DeviceNoun } from '../formFactor.js';
import type { Reach } from '../macReach.js';
import { isFingerprint } from '../pairingLink.js';
import type { SavedMac } from '../savedMacs.js';
import type { SessionLite, SessionStatus } from '../sessions.js';
import { renderAccountSection } from './accountScreens.js';
import { h, icon } from './dom.js';
import { actions, alert, button, notice, para, pathRow, pathSummary, screen, status, toggle, unusablePathRow } from './parts.js';
import type { Actions, Screen, ScreenContext, UnpairStep } from './screen.js';

type MacsScreen = Extract<Screen, { name: 'macs' }>;
type SettingsScreen = Extract<Screen, { name: 'settings' }>;

/** "Unpair from …?" and its answers: the same in a Mac's row of the list and on its settings. */
function unpairQuestion(mac: SavedMac, step: Exclude<UnpairStep, 'idle'>, a: Actions, className: string, device: DeviceNoun): HTMLElement {
  if (step === 'unreachable') {
    return h('div', { class: className },
      alert(`Couldn’t reach ${mac.name}, so it still lists this ${device}.`),
      para(`Remove it from this ${device} anyway, then remove it on the Mac when you can: Settings → Account.`, 'hint'),
      actions(
        button('Remove anyway', () => a.unpair(mac.id, true), 'danger'),
        button('Keep it', () => a.keepPaired(mac.id), 'quiet')));
  }
  const busy = step === 'busy';
  const question = `unpair-q-${mac.id}`;
  return h('div', { class: className, attrs: { role: 'group', 'aria-labelledby': question } },
    h('p', { attrs: { id: question } }, `Unpair from ${mac.name}? This ${device} loses access and forgets its key. Pair again to come back.`),
    busy ? status(`Telling ${mac.name}…`, true) : null,
    actions(
      button(busy ? 'Unpairing…' : 'Unpair', () => a.unpair(mac.id, false), 'danger', { disabled: busy, 'aria-busy': busy ? 'true' : null }),
      button('Keep it', () => a.keepPaired(mac.id), 'quiet', { disabled: busy })));
}

const REACH_WORDS: Record<Reach, string> = { online: 'Online', offline: 'Offline' };

/**
 * Nov 27 2026: whether the row answered, as a dot whose name says it (the row's button reads "Studio, Online, …"); no
 * text of its own, and nothing at all while there is no answer yet.
 */
export function reachDot(reach: Reach | undefined): HTMLElement | null {
  if (!reach) return null;
  return h('span', { class: 'mac-reach', attrs: { role: 'img', 'aria-label': REACH_WORDS[reach], 'data-reach': reach } });
}

const STATUS_WORDS: Record<SessionStatus, string> = {
  connecting: 'Starting', idle: 'Idle', prompting: 'Working', working: 'Working',
  approval: 'Needs approval', input: 'Needs an answer', waiting: 'Done', ended: 'Ended',
};

function sessionRow(mac: SavedMac, s: SessionLite, a: Actions, disabled: boolean): HTMLLIElement {
  const urgent = needsYou(s);
  const words = STATUS_WORDS[s.status];
  return h('li', {},
    h('button', {
      class: 'mac-session',
      // A stable id: each computer that answers draws the list again, and focus comes back to the row it was on.
      attrs: { type: 'button', id: `session-${mac.id}-${s.sessionId}`, disabled, 'data-session': s.sessionId, 'data-status': s.status, 'aria-label': `${s.title}, ${words}, on ${mac.name}` },
      on: { click: () => a.openSession(mac.id, s.sessionId) },
    },
    h('span', { class: 'mac-session-title' }, s.title),
    h('span', { class: `mac-session-status${urgent ? ' urgent' : ''}` }, urgent ? icon('warning', 'icon icon-sm') : null, words)));
}

/**
 * Dec 4 2026: the computer's sessions under its row, so one on another computer opens in one tap. Offline and
 * waiting-for-approval say nothing here: the row's dot and its line already do.
 */
function sessionsBlock(mac: SavedMac, view: MacSessions | undefined, a: Actions, busy: boolean): HTMLElement | null {
  if (!view || view.state === 'offline') return null;
  // No live region: every answer redraws the list, and a status per computer would be announced again each time.
  if (view.state === 'loading') return h('p', { class: 'mac-sessions-note' }, 'Loading sessions…');
  if (view.state === 'unavailable') {
    if (view.reason === 'pending') return null;
    return h('p', { class: 'mac-sessions-note' }, view.reason === 'signed-out' ? 'Open it to see its sessions.' : 'Couldn’t list its sessions.');
  }
  if (view.sessions.length === 0) return h('p', { class: 'mac-sessions-note' }, 'No sessions shared with this device.');
  return h('ul', { class: 'mac-sessions', attrs: { 'aria-label': `Sessions on ${mac.name}` } },
    ...view.sessions.map((s) => sessionRow(mac, s, a, busy)));
}

function macRow(mac: SavedMac, ctx: ScreenContext, s: MacsScreen): HTMLLIElement {
  const a = ctx.actions;
  const asking = s.unpair;
  const step = asking?.macId === mac.id ? asking.step : null;
  const busy = step === 'busy';
  const pending = mac.status === 'pending';
  const current = s.switchFrom === mac.id;
  const path = pathSummary(mac);
  const sub = pending
    ? h('span', { class: 'mac-sub' }, `Waiting for you to allow this ${ctx.device}`)
    : h('span', { class: `mac-sub ${path.warn ? 'warn' : 'safe'}` }, icon(path.warn ? 'warning' : 'lock', 'icon icon-sm'), path.text);
  // Unpairing asks inside the row tapped: two Macs can share a name (Oct 20 2026).
  return h('li', { class: 'mac', attrs: { 'data-unpairing': step ? 'true' : null, 'data-current': current ? 'true' : null } },
    h('button', {
      class: 'mac-open',
      attrs: { type: 'button', id: `open-${mac.id}`, 'data-mac': mac.id, disabled: busy, 'aria-current': current ? 'true' : null },
      on: { click: () => a.open(mac.id) },
    },
    reachDot(ctx.reach.get(mac.id)),
    icon('laptop'),
    h('span', { class: 'mac-text' },
      h('span', { class: 'mac-title' },
        h('span', { class: 'mac-name' }, mac.name),
        // Beside the name, so the path line keeps its one line at phone width.
        current ? h('span', { class: 'mac-current' }, 'Using now') : null),
      sub),
    icon('chevron', 'icon chevron')),
    h('button', {
      class: 'btn btn-quiet icon-btn',
      attrs: { type: 'button', 'aria-label': `Settings for ${mac.name}`, disabled: busy },
      on: { click: () => a.showSettings(mac.id) },
    }, icon('gear')),
    h('button', {
      class: 'btn btn-quiet icon-btn',
      attrs: { type: 'button', id: `unpair-${mac.id}`, 'aria-label': `Unpair from ${mac.name}`, 'aria-expanded': step ? 'true' : 'false', disabled: busy },
      on: { click: () => a.askUnpair(mac.id) },
    }, icon('trash')),
    step ? unpairQuestion(mac, step, a, 'mac-unpair', ctx.device) : null,
    pending ? null : sessionsBlock(mac, ctx.sessions.get(mac.id), a, busy));
}

export function renderMacs(s: Extract<Screen, { name: 'macs' }>, ctx: ScreenContext): HTMLElement {
  // Nov 27 2026: opened as the switcher from a computer's page, the bar goes back to that computer.
  const from = s.switchFrom ? ctx.macs.find((m) => m.id === s.switchFrom && m.status === 'active') : undefined;
  const back = from ? { label: `Back to ${from.name}`, onClick: () => ctx.actions.open(from.id) } : null;
  // Plan 17: signed in with nothing saved yet, the list is only the account's computers.
  return screen('Your computers', back,
    notice(s.notice),
    ctx.macs.length
      ? h('ul', { class: 'macs', attrs: { 'aria-label': 'Paired computers' } }, ...ctx.macs.map((m) => macRow(m, ctx, s)))
      : null,
    renderAccountSection(s, ctx),
    actions(
      button(ctx.macs.length ? 'Pair another computer' : 'Pair with a QR code', ctx.actions.showPair, 'secondary'),
      button(`This ${ctx.device}`, ctx.actions.showPhone, 'quiet')));
}

export function renderSettings(s: SettingsScreen, mac: SavedMac, ctx: ScreenContext): HTMLElement {
  const a = ctx.actions;
  const busy = s.step === 'busy';

  const paths = h('ul', { class: 'paths', attrs: { 'aria-label': 'Addresses' } },
    mac.tailnet ? pathRow('tailnet', mac.tailnet, mac.port) : null,
    mac.lan && !isFingerprint(mac.tlsFingerprint) ? unusablePathRow(mac.lan, mac.port) : null,
    mac.lan && isFingerprint(mac.tlsFingerprint) ? pathRow('lan', mac.lan, mac.port, mac.lanAllowed ? 'tried first' : 'not used', true) : null);

  // Dec 24 2026 (encrypted-only): without the Mac's pin the home network can't be used, so there is no switch for it.
  const lan = mac.lan && !isFingerprint(mac.tlsFingerprint)
    ? para(`The home network now needs this Mac’s certificate, which this ${ctx.device} doesn’t have. It learns it the next time it opens the Mac over Tailscale; otherwise pair again.`, 'hint')
    : mac.lan
    ? toggle({
        id: 'settings-lan',
        label: 'Use the home network',
        checked: mac.lanAllowed,
        hint: 'Faster at home, and encrypted: the app accepts only this Mac’s own certificate.',
        onChange: (allowed) => a.setLanAllowed(mac.id, allowed),
      })
    : para('This Mac has no home-network address, so only Tailscale is used.', 'hint');

  const unpair = s.step === 'idle'
    ? actions(button(`Unpair this ${ctx.device}`, () => a.askUnpair(mac.id), 'danger'))
    : unpairQuestion(mac, s.step, a, 'danger-zone', ctx.device);

  return screen(mac.name, { label: 'Your computers', onClick: a.showMacs },
    notice(s.notice),
    mac.phoneName ? para(`This ${ctx.device} is “${mac.phoneName}” on that Mac.`, 'hint') : null,
    actions(button(mac.status === 'pending' ? 'Check approval' : `Open ${mac.name}`, () => a.open(mac.id), 'primary', { disabled: busy })),
    h('h2', {}, 'Connection'),
    paths,
    lan,
    h('h2', {}, 'Unpair'),
    unpair);
}
