/** useComposerSheet — which of the message box's sheets is open. Another screen may ask for one (Info's Model ›). */
import { useCallback, useEffect, useState } from 'react';
import { useComposerDraftStore, type ComposerSheetRequest } from '@/stores/composerDraftStore';

export type OpenSheet =
  | { type: 'plus' }
  /** `start`: where the "/" or "@" that opened it was typed; null from a button. */
  | { type: 'command'; start: number | null }
  | { type: 'file'; start: number | null }
  | { type: 'model'; focus: 'model' | 'effort' }
  | { type: 'saved' }
  | { type: 'usage' };

export function useComposerSheet(sessionId: string) {
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  // One asked for before this composer mounted, then any later one.
  useEffect(() => {
    const take = (request: ComposerSheetRequest | null) => {
      if (request?.sessionId !== sessionId) return;
      useComposerDraftStore.getState().clearSheetRequest();
      setSheet({ type: 'model', focus: 'model' });
    };
    const first = setTimeout(() => take(useComposerDraftStore.getState().sheetRequest), 0);
    const unsubscribe = useComposerDraftStore.subscribe((s, prev) => {
      if (s.sheetRequest !== prev.sheetRequest) take(s.sheetRequest);
    });
    return () => {
      clearTimeout(first);
      unsubscribe();
    };
  }, [sessionId]);
  const closeSheet = useCallback(() => setSheet(null), []);
  const openModel = useCallback((focus: 'model' | 'effort') => setSheet({ type: 'model', focus }), []);
  return { sheet, setSheet, closeSheet, openModel };
}
