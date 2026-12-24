/**
 * transferHost — who carries out Copy / Move to another computer for this page (Dec 24 2026).
 *
 * In the desktop app: Electron main, straight. In the phone app: the Mac's own AASC window, asked through the server
 * (server/projectTransfer/windowAsk.ts; Full control only) and followed by asking how far it is. Nowhere else.
 */
import type { TransferProgress, TransferStartArgs, TransferStartResult, TransferTarget, WindowTransfer } from '@/types/projectTransfer';
import { IS_LITE } from '@/lib/edition';
import { isNativeMobileApp } from '@/lib/platform';
import { reachesSecurely } from '@/lib/projectTransferFormat';
import { TransferRequestError, windowTransferApi } from '@/lib/projectTransferApi';

export interface TransferHost {
  computers(): Promise<TransferTarget[]>;
  /** Resolves when it is over. */
  start(args: TransferStartArgs & { transferId: string }): Promise<TransferStartResult>;
  cancel(transferId: string, discard: boolean): Promise<{ ok: true } | { ok: false; error: string }>;
  onProgress(listener: (progress: TransferProgress) => void): () => void;
}

export const POLL_MS = 1_000;
/** The phone was off the network this long: stop waiting. The Mac goes on by itself. */
const LOST_AFTER = 60;

const listeners = new Set<(progress: TransferProgress) => void>();
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function follow(id: string): Promise<TransferStartResult> {
  for (let misses = 0; misses < LOST_AFTER;) {
    await wait(POLL_MS);
    let now: WindowTransfer;
    try {
      now = await windowTransferApi.read(id);
      misses = 0;
    } catch (err) {
      // Locked or forgotten: asking again won't change it here. The Mac goes on.
      if (err instanceof TransferRequestError && err.code) return { ok: false, error: err.message };
      misses += 1;
      continue;
    }
    const { progress, result } = now;
    if (progress) listeners.forEach((l) => l(progress));
    if (result) return result;
  }
  return { ok: false, error: 'This phone lost the Mac. The transfer may still be running there.' };
}

const phoneHost: TransferHost = {
  computers: () => windowTransferApi.computers(),
  async start(args) {
    await windowTransferApi.start(args);
    return follow(args.transferId);
  },
  async cancel(transferId, discard) {
    try {
      await windowTransferApi.cancel(transferId, discard);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  onProgress(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

const desktopHost: TransferHost = {
  computers: async () => (await window.electronAPI!.remotes!.list())
    .map((c) => ({ id: c.id, name: c.name, status: c.status, secure: reachesSecurely(c) })),
  start: (args) => window.electronAPI!.remotes!.projectTransferStart!(args),
  cancel: async (id, discard) => (await window.electronAPI?.remotes?.projectTransferCancel?.(id, discard)) ?? { ok: true },
  onProgress: (listener) => window.electronAPI?.remotes?.onProjectTransferProgress?.(listener) ?? (() => undefined),
};

export function transferHost(): TransferHost | null {
  if (IS_LITE) return null;
  if (typeof window.electronAPI?.remotes?.projectTransferStart === 'function') return desktopHost;
  return isNativeMobileApp() ? phoneHost : null;
}
