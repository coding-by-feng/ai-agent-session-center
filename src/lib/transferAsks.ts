/**
 * transferAsks — the desktop app's window doing a phone's Copy / Move (Dec 24 2026, server/projectTransfer/windowAsk.ts).
 * The server tells this computer's windows; the first desktop window to claim it hands it to Electron main and passes
 * the progress and the outcome back. A browser window can't send a project, so it stays out.
 */
import type { TransferAsk, TransferProgress } from '@/types/projectTransfer';
import { windowTransferApi } from '@/lib/projectTransferApi';
import { transferHost, type TransferHost } from '@/lib/transferHost';

/** How often the server hears how far it is; it takes a window silent for 45 s for a closed one. */
export const BEAT_MS = 1_000;

const failed = (err: unknown) => ({ ok: false as const, error: err instanceof Error && err.message ? err.message : 'That didn’t work on the Mac.' });

async function send(ask: TransferAsk, host: TransferHost): Promise<unknown> {
  if (!ask.start?.transferId) return failed(null);
  const args = { ...ask.start, transferId: ask.start.transferId };
  let last: TransferProgress | null = null;
  const tell = () => { void windowTransferApi.progress(args.transferId, last).catch(() => undefined); };
  const off = host.onProgress((progress) => {
    if (progress.transferId !== args.transferId) return;
    last = progress;
  });
  const beat = setInterval(tell, BEAT_MS);
  try {
    return await host.start(args);
  } finally {
    clearInterval(beat);
    off();
  }
}

async function carryOut(ask: TransferAsk, host: TransferHost): Promise<unknown> {
  if (ask.method === 'list') return host.computers();
  if (ask.method === 'cancel' && ask.cancel) return host.cancel(ask.cancel.transferId, ask.cancel.discard);
  return ask.method === 'start' ? send(ask, host) : failed(null);
}

export async function handleTransferAsk(ask: TransferAsk): Promise<void> {
  if (typeof window.electronAPI?.remotes?.projectTransferStart !== 'function') return;
  const host = transferHost();
  if (!host) return;
  try {
    await windowTransferApi.claim(ask.id);
  } catch {
    return; // Another window has it, or nobody waits any more.
  }
  const result = await carryOut(ask, host).catch(failed);
  await windowTransferApi.answer(ask.id, result).catch(() => undefined);
}
