/**
 * The phone Agenda's cloud line (Dec 19 2026, plan D11): "☁ Synced 3 min ago", "2 changes waiting", read from the
 * Mac's `GET /api/phone-agenda-sync` (no account details) every AGENDA_STATUS_POLL_MS while the page is shown. Nothing
 * when the Mac doesn't sync the agenda or an older Mac has no such route.
 */
import { useEffect, useState } from 'react';
import { authFetch } from '@/hooks/useAuth';
import { AGENDA_STATUS_POLL_MS, agendaSyncLine } from '@/lib/agendaSyncLine';
import { useClock } from '@/lib/chat/clock';
import type { AgendaSyncStatus } from '@/types/agendaSync';
import own from '@/styles/modules/PhoneAgenda.module.css';

type PhoneStatus = Omit<AgendaSyncStatus, 'account' | 'accountChanged'>;

async function readStatus(): Promise<PhoneStatus | null> {
  try {
    const res = await authFetch('/api/phone-agenda-sync');
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: PhoneStatus };
    return body.data && typeof body.data.state === 'string' ? body.data : null;
  } catch {
    return null;
  }
}

export default function PhoneAgendaSyncLine() {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const now = useClock();
  useEffect(() => {
    let live = true;
    const load = () => { if (document.visibilityState !== 'hidden') void readStatus().then((s) => { if (live) setStatus(s); }); };
    load();
    const timer = window.setInterval(load, AGENDA_STATUS_POLL_MS);
    return () => { live = false; window.clearInterval(timer); };
  }, []);
  if (!status || status.state === 'off') return null;
  const line = agendaSyncLine({ ...status, account: null, accountChanged: false }, now);
  const attention = status.state !== 'synced' && status.state !== 'pending';
  return (
    <p className={own.syncLine} role="status" data-attention={attention || undefined}>
      <span aria-hidden="true">☁ </span>{`Agenda cloud: ${line}`}
    </p>
  );
}
