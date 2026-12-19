/**
 * AgendaCloudButton — ☁ at the end of AGENDA's add row (Dec 11 2026). Says whether this Mac's tasks
 * are saved to the AASC Cloud account (Agenda Cloud Sync) and opens the same Cloud account dialog
 * as RESOURCES, where sync is turned on. Before, that state could only be found in RESOURCES.
 *
 * This Mac only: the sync routes sit behind RESOURCES' loopback gate (another device gets 404), so
 * a remote browser or Client shows nothing, like the RESOURCES tab itself.
 */
import { useCallback, useEffect, useState } from 'react';
import CloudAccountButton from '@/components/resources/cloud/CloudAccountButton';
import CloudSessionProvider from '@/components/resources/cloud/CloudSessionProvider';
import { getClientId } from '@/lib/deviceIdentity';
import { agendaSyncApi } from '@/lib/agendaSyncApi';
import { AGENDA_CLOUD_POLL_MS, agendaCloudLabel } from '@/lib/agendaCloudLabel';
import { useAgendaSyncStatusStore } from '@/lib/agendaSyncStatusStore';
import { isLocalDevice, usePresenceStore } from '@/stores/presenceStore';
import type { AgendaSyncStatus } from '@/types/agendaSync';

export default function AgendaCloudButton() {
  // Unknown (presence not loaded) reads as not-local, as NavBar does for RESOURCES.
  const isLocal = usePresenceStore((s) => isLocalDevice(s.devices, getClientId()));
  const [status, setLocalStatus] = useState<AgendaSyncStatus | null>(null);
  // Shared with the empty AGENDA (it offers the switch), so it reads the same poll.
  const share = useAgendaSyncStatusStore((s) => s.setStatus);
  const setStatus = useCallback((next: AgendaSyncStatus | null) => {
    setLocalStatus(next);
    share(next);
  }, [share]);
  const [tick, setTick] = useState(0);
  const reread = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!isLocal) return undefined;
    const ac = new AbortController();
    const read = async () => {
      try {
        const next = await agendaSyncApi.status(ac.signal);
        setStatus(next);
      } catch {
        // Unreadable (offline server, a refusal): say "checking" rather than a stale state.
        if (!ac.signal.aborted) setStatus(null);
      }
    };
    void read();
    const timer = setInterval(() => void read(), AGENDA_CLOUD_POLL_MS);
    return () => {
      ac.abort();
      clearInterval(timer);
      share(null);
    };
  }, [isLocal, tick, setStatus, share]);

  if (!isLocal) return null;
  // The account button and its dialog read the cloud connection from this provider, which
  // RESOURCES mounts around its whole tab; AGENDA has none of its own.
  return (
    <CloudSessionProvider>
      <CloudAccountButton label={agendaCloudLabel(status)} onClose={reread} />
    </CloudSessionProvider>
  );
}
