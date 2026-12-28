/**
 * Whether this window offers the account (sign-in, teams and sync in Settings › Account, and the person-with-gear button):
 * the Full edition, this Mac's own window, never a hosted dashboard. A remote browser, a phone and
 * a Client are not this Mac's window; Lite has no account. Until presence answers, not offered.
 */
import { getClientId } from '@/lib/deviceIdentity';
import { IS_LITE } from '@/lib/edition';
import { hostedParent } from '@/lib/hosted';
import { isLocalDevice, usePresenceStore } from '@/stores/presenceStore';

export function useAccountOffered(): boolean {
  const local = usePresenceStore((s) => isLocalDevice(s.devices, getClientId()));
  return !IS_LITE && local && !hostedParent();
}

/**
 * Whether this window offers the User Center (Dec 28 2026): this computer's own window, whatever the edition. Without
 * an account to offer it still holds the devices, the dashboard password and what is shared.
 */
export function useUserCenterOffered(): boolean {
  return usePresenceStore((s) => isLocalDevice(s.devices, getClientId()));
}

/** Marks the header button that opens Settings, so whatever closes Settings can hand focus back. */
export const SETTINGS_TRIGGER_ATTR = 'data-settings-trigger';

/** Focus the header's Settings button, if the header is showing (a session panel can hide it). */
export function focusSettingsTrigger(): void {
  document.querySelector<HTMLElement>(`[${SETTINGS_TRIGGER_ATTR}]`)?.focus();
}
