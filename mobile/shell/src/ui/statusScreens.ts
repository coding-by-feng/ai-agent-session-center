// statusScreens.ts — Approve on your Mac, Opening…, and Can't reach (AASC-17).
import { plannedPaths } from '../connectionPlan.js';
import { isFingerprint } from '../pairingLink.js';
import type { SavedMac } from '../savedMacs.js';
import { h } from './dom.js';
import { actions, alert, button, candidateRow, para, pathRow, screen, status, unusablePathRow } from './parts.js';
import type { Screen, ScreenContext } from './screen.js';

type ApproveScreen = Extract<Screen, { name: 'approve' }>;
type ConnectingScreen = Extract<Screen, { name: 'connecting' }>;
type OfflineScreen = Extract<Screen, { name: 'offline' }>;

/** "482913" → "482 913", read out digit by digit. */
function confirmCode(code: string): HTMLElement {
  return h('p', { class: 'code', attrs: { 'aria-label': `Code ${code.split('').join(' ')}` } },
    h('span', { attrs: { 'aria-hidden': 'true' } }, `${code.slice(0, 3)} ${code.slice(3)}`));
}

export function renderApprove(s: ApproveScreen, ctx: ScreenContext): HTMLElement {
  const a = ctx.actions;
  const { mac } = s;
  if (s.state === 'refused') {
    return screen('Not allowed', { label: 'Your computers', onClick: a.showMacs },
      para(`${mac.name} refused this ${ctx.device}, or the request expired. Requests last 10 minutes.`),
      para('Press Pair a phone or computer on the Mac again to start over.', 'hint'),
      actions(button('Pair again', a.showPair, 'primary')));
  }

  const line: Record<Exclude<typeof s.state, 'refused'>, [string, boolean]> = {
    waiting: [`Waiting for ${mac.name}…`, true],
    unreachable: [`Can’t reach ${mac.name} right now. Still trying…`, true],
    stalled: [`Still waiting. Allow this ${ctx.device} on your Mac, then check again.`, false],
    error: [s.message ?? 'Something went wrong. Still trying…', true],
    cancelling: ['Cancelling…', true],
  };
  const [text, busy] = line[s.state];

  return screen('Approve on your Mac', null,
    para(`${mac.name} asks: Allow “${mac.phoneName || `this ${ctx.device}`}”? Press Allow only if it shows this code:`),
    mac.confirmCode ? confirmCode(mac.confirmCode) : para(`This ${ctx.device} lost its code. Cancel and pair again.`, 'hint'),
    status(text, busy),
    para('Codes don’t match? Press Deny on your Mac: someone else scanned your QR.', 'hint'),
    s.state === 'cancelling' ? null : actions(
      s.state === 'stalled' ? button('Check again', () => a.checkAgain(mac.id), 'primary') : null,
      button('Cancel pairing', () => a.cancelApproval(mac.id), 'quiet')));
}

export function renderConnecting(s: ConnectingScreen, mac: SavedMac, ctx: ScreenContext): HTMLElement {
  return screen(s.reauth ? `Signing in to ${mac.name}` : `Opening ${mac.name}`, null,
    s.reauth ? para(`Your session ended, so the app signs in again with this ${ctx.device}’s key.`) : null,
    status(s.status, true),
    actions(button('Cancel', ctx.actions.showMacs, 'quiet')));
}

/** Nov 10 2026: the Mac answered on this Wi-Fi with the home network off for it (lanOffer.ts). Asked once per Mac. */
export function renderLanOffer(mac: SavedMac, ctx: ScreenContext): HTMLElement {
  const a = ctx.actions;
  // Offered only for a Mac whose pin this phone holds (lanOffer.ts), so the home network is encrypted too.
  return screen('Use the home network?', null,
    para(`${mac.name} is on this Wi-Fi (${mac.lan}). Opening it over the home network is faster here than Tailscale.`),
    para('It’s encrypted with this Mac’s own certificate. You can change this later in this Mac’s settings.', 'hint'),
    actions(
      button('Use the home network', () => a.useHomeNetwork(mac.id), 'primary'),
      button('Not now', () => a.skipHomeNetwork(mac.id), 'quiet')));
}

export function renderOffline(s: OfflineScreen, mac: SavedMac, ctx: ScreenContext): HTMLElement {
  const a = ctx.actions;
  const tried = s.tried.length ? s.tried : plannedPaths(mac);
  const pinned = isFingerprint(mac.tlsFingerprint);
  // Dec 24 2026 (encrypted-only): a home network without a pin is never tried; it is listed as needing a new pairing.
  const lanUnused = mac.lan !== null && pinned && !mac.lanAllowed;
  const lanNeedsPairing = mac.lan !== null && !pinned;

  const list = h('ul', { class: 'paths', attrs: { 'aria-label': 'Paths tried' } },
    ...tried.map((c) => candidateRow(c, mac.port, 'no answer')),
    lanUnused && mac.lan ? pathRow('lan', mac.lan, mac.port, 'not allowed', true) : null,
    lanNeedsPairing && mac.lan ? unusablePathRow(mac.lan, mac.port) : null);

  const title = s.message ? `Couldn’t open ${mac.name}` : `Can’t reach ${mac.name}`;
  const listed = tried.length || lanUnused || lanNeedsPairing;
  return screen(title, { label: 'Your computers', onClick: a.showMacs },
    alert(s.message),
    listed ? h('h2', {}, tried.length ? 'Tried' : 'Paths') : null,
    list,
    tried.length === 0 && !s.insecure ? para('This Mac has no Tailscale address and the home network isn’t allowed for it.', 'lead') : null,
    s.message ? null : para('Check that Tailscale is on for both devices and AASC is running on the Mac.', 'hint'),
    lanUnused ? para('At home? Allowing the home network for this Mac may reach it.', 'hint') : null,
    lanNeedsPairing && !s.insecure ? para('At home? Pair again to use the home network: it now needs this Mac’s certificate.', 'hint') : null,
    s.insecure
      ? actions(button('Pair again', a.showPair, 'primary'), button('Try again', a.retry, 'secondary'))
      : actions(
        button('Try again', a.retry, 'primary'),
        lanUnused ? button('Allow the home network…', () => a.showSettings(mac.id), 'secondary') : button('Mac settings', () => a.showSettings(mac.id), 'secondary')));
}
