/**
 * SessionNotesSegment — a session's Notes tab on the phone (Dec 25 2026; it was a page under Info): the desktop's
 * NotesTab in the phone's dress, loaded on first use. A note being typed is kept while another tab shows.
 */
import { lazy, Suspense } from 'react';
import type { Session } from '@/types';
import { EmptyState } from '../kit';
import styles from '@/styles/modules/mobile/SessionInfo.module.css';
import dress from '@/styles/modules/PhoneDress.module.css';

const NotesTab = lazy(() => import('@/components/session/NotesTab'));

export default function SessionNotesSegment({ session }: { session: Session }) {
  return (
    <div className={styles.scroll}>
      <Suspense fallback={<EmptyState live title="Loading…" />}>
        <div className={`${styles.tab} ${dress.dress}`}>
          <NotesTab key={session.sessionId} sessionId={session.sessionId} projectPath={session.projectPath} keepDraft />
        </div>
      </Suspense>
    </div>
  );
}
