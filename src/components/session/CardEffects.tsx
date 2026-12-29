/**
 * CardEffects — the main window's card effects (Dec 29 2026, Full only): watches for a session that needs you or
 * finishes, shakes its card in the list and on the LIVE board, and shows its robot. Mounted once, in App's layout.
 */
import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { useCardEffects } from '@/hooks/useCardEffects';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import CardRobot from './CardRobot';

export default function CardEffects() {
  const openId = useSessionStore((s) => s.selectedSessionId);
  // Folded away, or under the calls panel.
  const hidden = useUiStore((s) => s.detailPanelMinimized || s.callFocusOpen);
  const navigate = useNavigate();
  useCardEffects({ openId: hidden ? null : openId, enabled: true });
  const open = useCallback((sessionId: string) => {
    useSessionStore.getState().selectSession(sessionId);
    useUiStore.getState().restoreDetailPanel();
    navigate('/');
  }, [navigate]);
  return <CardRobot onOpen={open} />;
}
