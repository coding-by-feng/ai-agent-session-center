/**
 * PhoneDays — PROMPTS → Days on a phone (Dec 19 2026, plan D14): one local day's typed prompts, grouped
 * project › room › session, with ‹ › to step days.
 *
 *  - On the Mac itself: the whole day and its kept summary (`/api/daily-review`).
 *  - A remote device: the sessions shared with it (`/api/shared-daily-review`); no summary, since the kept
 *    one was written from every session that day. Writing a summary stays on the Mac.
 *
 *   ‹  Fri 19 Dec  ›                      12 prompts · 3 sessions
 *   agent-manager › Mobile › Phone polish   …
 */
import { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { authFetch } from '@/hooks/useAuth';
import { readJson } from '@/lib/requestJson';
import { useSessionStore } from '@/stores/sessionStore';
import EmptyState from '@/components/ui/EmptyState';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import DailyReviewTree from '@/components/prompts/DailyReviewTree';
import { useIsHostDevice } from './hostAccess';
import { HostOnlyNote } from './PhoneViewBar';
import { localDay, shiftDay } from '@/lib/localDay';
import type { DailyReview } from '@/types/dailyReview';
import styles from '@/styles/modules/PhoneViews.module.css';

function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

export default function PhoneDays() {
  const host = useIsHostDevice();
  const today = useMemo(() => localDay(new Date()), []);
  const [day, setDay] = useState(today);
  const sessions = useSessionStore((s) => s.sessions);
  const selectSession = useSessionStore((s) => s.selectSession);
  const navigate = useNavigate();
  const liveIds = useMemo(() => new Set(sessions.keys()), [sessions]);
  const path = host ? '/api/daily-review' : '/api/shared-daily-review';

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['phone-days', path, day],
    queryFn: async () => {
      const review = await readJson<DailyReview>(await authFetch(`${path}?day=${encodeURIComponent(day)}`), 'Could not load this day');
      // A Mac that answers in another shape is an error here, never a crash of the whole phone app.
      if (!review || typeof review !== 'object' || !Array.isArray(review.projects)) throw new Error('This Mac answered in a shape this phone can’t read');
      return review;
    },
  });

  const open = useCallback((id: string) => {
    if (!sessions.has(id)) return;
    selectSession(id);
    navigate('/');
  }, [sessions, selectSession, navigate]);

  const body = () => {
    if (isLoading) return <EmptyState busy fill title="Loading the day…" />;
    if (isError || !data) {
      return <EmptyState fill tone="error" title="Could not load this day" hint={error?.message} action={<Button onClick={() => void refetch()}>Retry</Button>} />;
    }
    if (data.promptCount === 0) {
      return <EmptyState fill title="Nothing typed this day" hint={host ? undefined : 'Only sessions shared with this phone are counted.'} />;
    }
    return (
      <>
        {data.summary && <p className={styles.daySummary}>{data.summary.text}</p>}
        <DailyReviewTree review={data} liveIds={liveIds} onOpen={open} />
      </>
    );
  };

  return (
    <div className={styles.view} data-testid="phone-days">
      <div className={styles.dayBar}>
        <IconButton label="Previous day" tooltip={false} onClick={() => setDay((d) => shiftDay(d, -1))}>‹</IconButton>
        <div className={styles.dayMiddle}>
          <span className={styles.dayLabel} aria-live="polite">{day === today ? `Today · ${dayLabel(day)}` : dayLabel(day)}</span>
          {data && data.promptCount > 0 && (
            <span className={styles.dayCount}>{`${data.promptCount} prompt${data.promptCount === 1 ? '' : 's'} · ${data.sessionCount} session${data.sessionCount === 1 ? '' : 's'}`}</span>
          )}
        </div>
        <IconButton label="Next day" tooltip={false} disabled={day >= today} onClick={() => setDay((d) => shiftDay(d, 1))}>›</IconButton>
      </div>
      {!host && <HostOnlyNote>The day’s summary and sessions not shared with this phone are on your Mac.</HostOnlyNote>}
      <div className={styles.scroll}>{body()}</div>
    </div>
  );
}
