/**
 * One act on another computer's shared session from this window (plan Part B, Dec 19 2026): a refusal shows as a toast
 * in that computer's fixed words, and the computer's list is read again either way.
 */
import { showToast } from '@/components/ui/ToastContainer';
import { actOnComputer, type ComputerAction } from '@/lib/computersApi';
import { refreshComputer } from '@/stores/computerControlStore';

export async function runRemoteAct(computerId: string, sessionId: string, action: ComputerAction, args: Record<string, unknown> = {}): Promise<boolean> {
  try {
    await actOnComputer(computerId, sessionId, action, args);
    return true;
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), 'error');
    return false;
  } finally {
    void refreshComputer(computerId);
  }
}
