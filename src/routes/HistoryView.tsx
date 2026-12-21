/**
 * HistoryView — the HISTORY tab: SQLite-backed session search (filters, sort,
 * pagination) and a per-session detail dialog (Conversation / Activity, in
 * components/history/SessionDetailDialog).
 *
 * A row is a stretched <button> that opens the detail, with Resume and Delete
 * as sibling IconButtons: a button cannot contain a button, and a click-only
 * <div> row is out of the keyboard's reach.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { authFetch } from '@/hooks/useAuth';
import { canRetry, readJson } from '@/lib/requestJson';
import { uniqueProjectOptions } from '@/lib/projectOptions';
import { focusSiblingAfterRemoval } from '@/lib/focusAfterRemoval';
import { requestSessionResume } from '@/lib/sessionActions';
import { groupArchivedByRoom, refileResumed, type ArchiveGroup } from '@/lib/sessionArchive';
import { useRoomStore } from '@/stores/roomStore';
import { formatDate, plural, sessionDuration, sessionName, statusChip } from '@/lib/historyFormat';
import { useUiStore } from '@/stores/uiStore';
import SessionDetailDialog from '@/components/history/SessionDetailDialog';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import StaleNote from '@/components/ui/StaleNote';
import Field from '@/components/ui/Field';
import IconButton from '@/components/ui/IconButton';
import NativeSelect from '@/components/ui/NativeSelect';
import type { NativeSelectOption } from '@/components/ui/NativeSelect';
import Pagination from '@/components/ui/Pagination';
import SearchInput from '@/components/ui/SearchInput';
import ViewModeSwitch, { type ViewMode } from '@/components/ui/ViewModeSwitch';
import { useViewMode } from '@/hooks/useViewMode';
import TextInput from '@/components/ui/TextInput';
import TrashIcon from '@/components/ui/TrashIcon';
import { showToast } from '@/components/ui/ToastContainer';
import type { DistinctProject, SessionSearchResponse, DbSessionRow } from '@/types';
import {
  HISTORY_PAGE_SIZE as PAGE_SIZE,
  HISTORY_SORT_OPTIONS as SORT_OPTIONS,
  HISTORY_STATUS_OPTIONS as STATUS_OPTIONS,
  INITIAL_HISTORY_FILTERS as INITIAL_FILTERS,
  buildHistorySearchParams as buildSearchParams,
  historySummaryLine as summaryLine,
  type HistoryFilters as Filters,
} from '@/lib/historyQuery';
import styles from '@/styles/modules/History.module.css';

const DETAIL_MODAL_ID = 'history-session-detail';
/** The stretched open button of a row — the focus target after a delete. */
const ROW_OPEN = '[data-row-open]';

/** The HISTORY tab. A phone has its own, in the phone app (More → History). */
export default function HistoryView() {
  // List by default: a session is a few short, uniform facts (Dec 10 2026, the shared List view / Card view switch).
  const [layout, setLayout] = useViewMode('history', 'card');
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<Filters>(INITIAL_FILTERS);
  // `/history?session=<id>`: see the effect below.
  const [linkedSession] = useState(() => new URLSearchParams(window.location.search).get('session'));
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(linkedSession);
  // The row button that opened the detail: focus goes back to it on close.
  const openerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const activeModal = useUiStore((s) => s.activeModal);
  const openModal = useUiStore((s) => s.openModal);

  // `/history?session=<id>` (an agenda task's link to an ended session, Dec 2 2026) opens that session's detail once;
  // the parameter is then dropped, so a reload does not open it again. Read from the address itself: the tab mounts
  // fresh when a link brings it here, and it renders with or without a router.
  useEffect(() => {
    if (!linkedSession) return;
    openModal(DETAIL_MODAL_ID);
    const url = new URL(window.location.href);
    url.searchParams.delete('session');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }, [linkedSession, openModal]);

  // Leaving the tab must not strand the modal id with no dialog behind it.
  useEffect(() => () => {
    const ui = useUiStore.getState();
    if (ui.activeModal === DETAIL_MODAL_ID) ui.closeModal();
  }, []);

  // Fetch projects for filter dropdown
  const { data: projects } = useQuery({
    queryKey: ['db-projects'],
    queryFn: async () =>
      readJson<DistinctProject[]>(
        await authFetch('/api/db/projects'),
        'Failed to load projects',
      ),
    staleTime: 60_000,
  });

  // Fetch sessions
  // keepPreviousData: a new page or filter keeps the old rows (and the pager)
  // up until its answer lands. Without it `total` dropped to 0, Pagination
  // unmounted the focused Next button, and keyboard focus fell to <body>.
  const { data: searchResult, isLoading, isError, error, refetch, dataUpdatedAt } = useQuery({
    queryKey: ['db-sessions', filters],
    queryFn: async () =>
      readJson<SessionSearchResponse>(
        await authFetch(`/api/db/sessions?${buildSearchParams(filters)}`),
        'Failed to load sessions',
      ),
    placeholderData: keepPreviousData,
  });

  const updateFilter = useCallback(
    <K extends keyof Filters>(key: K, value: Filters[K]) => {
      setFilters((prev) => ({ ...prev, [key]: value, page: key === 'page' ? (value as number) : 1 }));
      // New rows start at the top (the previous page stays up while loading).
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    },
    [],
  );

  const clearFilters = useCallback(() => {
    setFilters((prev) => ({ ...prev, query: '', project: '', status: '', dateFrom: '', dateTo: '', page: 1 }));
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, []);

  const handleOpen = useCallback(
    (sessionId: string, opener: HTMLElement) => {
      openerRef.current = opener;
      setSelectedSessionId(sessionId);
      openModal(DETAIL_MODAL_ID);
    },
    [openModal],
  );

  const handleCloseDetail = useCallback(() => {
    setSelectedSessionId(null);
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener?.isConnected) opener.focus();
  }, []);

  // A failed delete used to be silent (no res.ok check), and a network error
  // an unhandled rejection; both now say so.
  const handleDelete = useCallback(
    async (sessionId: string, row: Element | null) => {
      if (!window.confirm('Delete this session from history? This cannot be undone.')) return;
      try {
        await readJson<unknown>(
          await authFetch(`/api/db/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }),
          'Could not delete the session',
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 'error');
        return;
      }
      // The focused Delete leaves with its row: hand focus to a neighbouring
      // row, or to the search box when the page empties.
      focusSiblingAfterRemoval(row, ROW_OPEN, viewRef.current?.querySelector<HTMLElement>('[data-search-input]'));
      queryClient.invalidateQueries({ queryKey: ['db-sessions'] });
    },
    [queryClient],
  );

  // Most rows are only in the history; the server resumes those as a new card, and leaves a session
  // that is still running alone (see `resumeFromHistory` in server/apiRouter.ts).
  // An archived row comes back into the room it was archived from (src/lib/sessionArchive.ts), or into
  // none when that room has been deleted since; either way it leaves Archived.
  // One resume per row at a time: a second click (or Resume all) before the new card re-keys would open a second copy.
  const resuming = useRef(new Set<string>());
  const resumeOne = useCallback(async (sessionId: string): Promise<boolean> => {
    if (resuming.current.has(sessionId)) return true;
    resuming.current.add(sessionId);
    try {
      const result = await requestSessionResume(sessionId, undefined, authFetch);
      showToast(result.message, !result.ok ? 'error' : result.alreadyRunning ? 'info' : 'success');
      if (result.ok && result.terminalId && result.archiveRoom) {
        const label = result.archiveRoom.path || result.archiveRoom.name;
        const outcome = await refileResumed(result.terminalId, result.archiveRoom);
        if (outcome === 'room-gone') showToast(`Its room, ${label}, was deleted: the session is in no room`, 'info');
        else if (outcome === 'refused') showToast(`Couldn’t put it back in ${label}`, 'error');
      }
      return result.ok;
    } catch (err) {
      showToast((err as Error).message, 'error');
      return false;
    } finally {
      resuming.current.delete(sessionId);
    }
  }, []);

  const handleResume = useCallback(
    async (sessionId: string) => {
      const ok = await resumeOne(sessionId);
      if (ok) queryClient.invalidateQueries({ queryKey: ['db-sessions'] });
    },
    [resumeOne, queryClient],
  );

  // One room's archived sessions, one at a time; stops at the first that fails (a full terminal budget
  // answers 429) and says how far it got.
  const handleResumeAll = useCallback(
    async (group: ArchiveGroup) => {
      let done = 0;
      for (const row of group.rows) {
        if (!(await resumeOne(row.id))) break;
        done += 1;
      }
      if (done < group.rows.length) showToast(`Resumed ${done} of ${group.rows.length} from ${group.label}`, 'error');
      queryClient.invalidateQueries({ queryKey: ['db-sessions'] });
    },
    [resumeOne, queryClient],
  );

  const rooms = useRoomStore((st) => st.rooms);
  const liveRoomIds = useMemo(() => new Set(rooms.map((r) => r.id)), [rooms]);

  const projectOptions = useMemo<readonly NativeSelectOption[]>(
    () => [{ value: '', label: 'All' }, ...uniqueProjectOptions(projects)],
    [projects],
  );

  const sessions = searchResult?.sessions ?? [];
  const total = searchResult?.total ?? 0;
  const totalPages = Math.ceil(total / PAGE_SIZE);
  const filtersActive = Boolean(
    filters.query || filters.project || filters.status || filters.dateFrom || filters.dateTo,
  );

  const renderResults = (): ReactNode => {
    if (isLoading) return <EmptyState busy fill title="Loading sessions…" />;
    // A failed BACKGROUND refetch keeps the rows on screen (see the note
    // below); only a load with nothing to show becomes the error state.
    if (isError && !searchResult) {
      return (
        <EmptyState
          tone="error"
          fill
          title="Could not load sessions"
          hint={error?.message}
          action={canRetry(error) ? <Button onClick={() => refetch()}>Retry</Button> : undefined}
        />
      );
    }
    if (sessions.length === 0) {
      // Rows can vanish under an open page (deleted here or on another device).
      if (total > 0) {
        return (
          <EmptyState
            fill
            title="No sessions on this page"
            action={<Button onClick={() => updateFilter('page', totalPages)}>Go to last page</Button>}
          />
        );
      }
      if (filtersActive) {
        return (
          <EmptyState
            fill
            title="No sessions match these filters"
            hint="Try a different search, or clear the filters."
            action={<Button onClick={clearFilters}>Clear filters</Button>}
          />
        );
      }
      return (
        <EmptyState fill title="No sessions recorded yet" hint="Sessions appear here once an agent session has run." />
      );
    }
    const listClass = layout === 'card' ? `${styles.list} ${styles.cardGrid}` : styles.list;
    const rowsOf = (rows: readonly DbSessionRow[]) => rows.map((s) => (
      <SessionRow
        key={s.id}
        session={s}
        now={dataUpdatedAt}
        onOpen={handleOpen}
        onResume={handleResume}
        onDelete={handleDelete}
      />
    ));
    // Archived: grouped by the room each was archived from (this page's rows).
    if (filters.status === 'archived') {
      return (
        <>
          {isError && <StaleNote onRetry={canRetry(error) ? () => refetch() : undefined} />}
          {groupArchivedByRoom(sessions, liveRoomIds).map((group) => (
            <ArchiveGroupSection key={group.key || 'none'} group={group} partial={totalPages > 1} onResumeAll={handleResumeAll}>
              <ul className={listClass} role="list">{rowsOf(group.rows)}</ul>
            </ArchiveGroupSection>
          ))}
        </>
      );
    }
    return (
      <>
        {isError && <StaleNote onRetry={canRetry(error) ? () => refetch() : undefined} />}
        {/* role="list": Safari/VoiceOver drops list semantics once list-style is none. */}
        <ul className={listClass} role="list">{rowsOf(sessions)}</ul>
      </>
    );
  };

  return (
    <div ref={viewRef} className={styles.view} data-testid="history-view">
      <HistoryHeader
        filters={filters}
        projectOptions={projectOptions}
        summary={searchResult ? summaryLine(total, filters.page, sessions.length) : ''}
        onChange={updateFilter}
        layout={layout}
        onLayout={setLayout}
      />

      <div ref={bodyRef} className={styles.body}>{renderResults()}</div>

      <Pagination
        page={filters.page}
        totalPages={totalPages}
        onPageChange={(p) => updateFilter('page', p)}
        label="Session pages"
      />

      {selectedSessionId && activeModal === DETAIL_MODAL_ID && (
        <SessionDetailDialog
          key={selectedSessionId}
          modalId={DETAIL_MODAL_ID}
          sessionId={selectedSessionId}
          listed={sessions.find((s) => s.id === selectedSessionId)}
          onClose={handleCloseDetail}
        />
      )}
    </div>
  );
}

// ---- Toolbar ---------------------------------------------------------------

interface HistoryHeaderProps {
  filters: Filters;
  projectOptions: readonly NativeSelectOption[];
  summary: string;
  onChange: <K extends keyof Filters>(key: K, value: Filters[K]) => void;
  layout: ViewMode;
  onLayout: (mode: ViewMode) => void;
}

function HistoryHeader({ filters, projectOptions, summary, onChange, layout, onLayout }: HistoryHeaderProps) {
  const descending = filters.sortDir === 'desc';
  return (
    <header className={styles.header}>
      <div className={styles.toolbar} role="search" aria-label="Filter sessions">
        <SearchInput
          variant="field"
          ariaLabel="Search prompts"
          className={styles.search}
          value={filters.query}
          onChange={(v) => onChange('query', v)}
          placeholder="Search prompts..."
        />
        <Field label="Project" className={styles.filterField}>
          <NativeSelect
            className={styles.filterControl}
            value={filters.project}
            onChange={(v) => onChange('project', v)}
            options={projectOptions}
          />
        </Field>
        <Field label="Status" className={styles.filterField}>
          <NativeSelect
            className={styles.filterControl}
            value={filters.status}
            onChange={(v) => onChange('status', v)}
            options={STATUS_OPTIONS}
          />
        </Field>
        <div className={styles.group}>
          <Field label="From" className={styles.filterField}>
            <TextInput
              type="date"
              className={styles.filterControl}
              value={filters.dateFrom}
              onChange={(e) => onChange('dateFrom', e.target.value)}
            />
          </Field>
          <Field label="To" className={styles.filterField}>
            <TextInput
              type="date"
              className={styles.filterControl}
              value={filters.dateTo}
              onChange={(e) => onChange('dateTo', e.target.value)}
            />
          </Field>
        </div>
        <div className={styles.group}>
          <Field label="Sort" className={styles.filterField}>
            <NativeSelect
              className={styles.filterControl}
              value={filters.sortBy}
              onChange={(v) => onChange('sortBy', v)}
              options={SORT_OPTIONS}
            />
          </Field>
          <Button
            icon={<SortArrowIcon descending={descending} />}
            // The name starts with the visible word (WCAG 2.5.3): "click Desc" works by voice.
            aria-label={descending ? 'Descending sort' : 'Ascending sort'}
            onClick={() => onChange('sortDir', descending ? 'asc' : 'desc')}
          >
            {descending ? 'Desc' : 'Asc'}
          </Button>
          <ViewModeSwitch value={layout} onChange={onLayout} />
        </div>
      </div>
      <p className={styles.summary}>{summary}</p>
    </header>
  );
}

// ---------------------------------------------------------------------------
// Icons — one 24-grid stroke wrapper; the buttons size the glyph and name it
// ---------------------------------------------------------------------------

function Icon({ children, strokeWidth = 2 }: { children: ReactNode; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

const ResumeIcon = () => (
  <Icon>
    <polyline points="1 4 1 10 7 10" />
    <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
  </Icon>
);

const SortArrowIcon = ({ descending }: { descending: boolean }) => (
  <Icon strokeWidth={2.5}>
    <line x1="12" y1="5" x2="12" y2="19" />
    <polyline points={descending ? '19 12 12 19 5 12' : '5 12 12 5 19 12'} />
  </Icon>
);

// ---- Archived: one section per room ----------------------------------------

function ArchiveGroupSection({ group, partial, onResumeAll, children }: {
  group: ArchiveGroup;
  /** More pages hold archived sessions: the group is this page's part of the room, and says so. */
  partial: boolean;
  onResumeAll: (group: ArchiveGroup) => Promise<void>;
  children: ReactNode;
}) {
  const headingId = useId();
  const [busy, setBusy] = useState(false);
  const resumeAll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onResumeAll(group);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.archiveGroup} aria-labelledby={headingId} data-testid="archive-group">
      <header className={styles.archiveGroupHeader}>
        <h3 id={headingId} className={styles.archiveGroupTitle} title={group.label}>
          {group.label}
          {group.gone && <span className={styles.archiveGroupGone}> (deleted)</span>}
        </h3>
        <span className={styles.archiveGroupCount}>{plural(group.rows.length, 'session')}</span>
        {group.rows.length > 1 && (
          <Button
            icon={<ResumeIcon />}
            aria-describedby={headingId}
            onClick={() => void resumeAll()}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? 'Resuming…' : partial ? `Resume these ${group.rows.length}` : 'Resume all'}
          </Button>
        )}
      </header>
      {children}
    </section>
  );
}

// ---- Session list ----------------------------------------------------------

interface SessionRowProps {
  session: DbSessionRow;
  now: number;
  onOpen: (sessionId: string, opener: HTMLElement) => void;
  onResume: (sessionId: string) => void;
  onDelete: (sessionId: string, row: Element | null) => void;
}

function SessionRow({ session, now, onOpen, onResume, onDelete }: SessionRowProps) {
  const nameId = useId();
  const name = sessionName(session);
  const chip = statusChip(session);

  return (
    <li className={styles.row}>
      <button
        type="button"
        className={styles.rowOpen}
        data-row-open=""
        onClick={(e) => onOpen(session.id, e.currentTarget)}
      >
        <span id={nameId} className={styles.rowTitle} title={name}>{name}</span>
        <span className={styles.rowProject} title={session.project_name}>{session.project_name}</span>
        <span className={styles.rowDate}>{formatDate(session.started_at, now)}</span>
        <span className={styles.rowDuration}>{sessionDuration(session, now)}</span>
        <span className={styles.rowStatus}>
          <Chip tone={chip.tone} title={chip.title}>{chip.label}</Chip>
        </span>
        <span className={styles.rowPrompts}>{plural(session.total_prompts, 'prompt')}</span>
        <span className={styles.rowTools}>{plural(session.total_tool_calls, 'tool')}</span>
      </button>
      {/* Every row repeats these two names; the description says which row. */}
      <IconButton label="Resume session" aria-describedby={nameId} onClick={() => onResume(session.id)}>
        <ResumeIcon />
      </IconButton>
      <IconButton
        label="Delete session"
        tone="danger"
        aria-describedby={nameId}
        onClick={(e) => onDelete(session.id, e.currentTarget.closest('li'))}
      >
        <TrashIcon />
      </IconButton>
    </li>
  );
}
