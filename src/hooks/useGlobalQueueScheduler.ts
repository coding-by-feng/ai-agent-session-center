/**
 * useGlobalQueueScheduler — runs the queues of every session once a second while mounted (lib/queueRunner.ts).
 *
 * Mounted once per window (DesktopAutomation), not in the QUEUE tab: that exists only for the session on screen.
 */
import { useEffect } from 'react';
import { createQueueRunner } from '@/lib/queueRunner';

const TICK_MS = 1000;

export function useGlobalQueueScheduler(): void {
  useEffect(() => {
    const runner = createQueueRunner();
    runner.tick();
    const timer = setInterval(runner.tick, TICK_MS);
    return () => {
      clearInterval(timer);
      runner.stop();
    };
  }, []);
}
