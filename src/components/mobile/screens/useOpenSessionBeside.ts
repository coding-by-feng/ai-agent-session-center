/** The session open in the iPad's right pane beside the list ('' on a phone, or with none open). */
import { parsePhonePath } from '@/lib/chat/phoneRoutes';
import { usePhoneNavStore } from '@/stores/phoneNavStore';

export function useOpenSessionBeside(): string {
  return usePhoneNavStore((s) => {
    if (!s.split) return '';
    const route = parsePhonePath(s.stacks[s.tab][1] ?? '');
    return route && 'sessionId' in route ? route.sessionId : '';
  });
}
