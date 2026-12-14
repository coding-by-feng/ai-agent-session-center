/**
 * cloudActions — the dialog request the view's CloudActionDialogs shows (`openCloudDialog`), asked
 * for by the Library's bulk bar (Oct 23 2026; restored Dec 7 2026). A module of its own so the
 * dialogs file exports components only.
 */
import { create } from 'zustand';
import type { SyncItem } from '@/types/cloudResources';

export type CloudDialogRequest =
  /** Save these Library resources (catalog ids); `onSaved` runs once the save started. */
  | { kind: 'save'; catalogIds: readonly string[]; onSaved?: () => void }
  | { kind: 'sync'; item: SyncItem }
  | { kind: 'resolve'; item: SyncItem };

export const useCloudDialog = create<{ request: CloudDialogRequest | null }>(() => ({
  request: null,
}));
export const openCloudDialog = (request: CloudDialogRequest) =>
  useCloudDialog.setState({ request });
export const closeCloudDialog = () => useCloudDialog.setState({ request: null });
