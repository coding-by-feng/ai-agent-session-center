/**
 * useIsHostDevice — is this window on the computer AASC runs on? Decided by the server (presence `isLocal`), never by
 * size or user agent. Unknown (presence not loaded yet) reads as another device: the safe state.
 */
import { usePresenceStore, isLocalDevice } from '@/stores/presenceStore';
import { getClientId } from '@/lib/deviceIdentity';

export function useIsHostDevice(): boolean {
  return usePresenceStore((s) => isLocalDevice(s.devices, getClientId()));
}
