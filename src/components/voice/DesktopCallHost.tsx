/**
 * DesktopCallHost — mounts DesktopCallPanel only while this window has a call (Dec 2 2026), so the panel's chunk
 * loads with the first call. Every window whose terminal toolbar can start a call renders one: the main layout and
 * the pop-out terminal and session windows (each window runs its own call store).
 */
import { lazy, Suspense } from 'react';
import { useVoiceCallStore } from '@/stores/voiceCallStore';

const DesktopCallPanel = lazy(() => import('@/components/voice/DesktopCallPanel'));

export default function DesktopCallHost() {
  const calling = useVoiceCallStore((s) => s.phase !== 'idle');
  if (!calling) return null;
  return (
    <Suspense fallback={null}>
      <DesktopCallPanel />
    </Suspense>
  );
}
