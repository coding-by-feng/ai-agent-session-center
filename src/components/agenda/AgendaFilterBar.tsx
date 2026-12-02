/** AgendaFilterBar — search, the quick filters with their counts, grouping, sort, tag, layout and completed. */
import { useMemo, type RefObject } from 'react';
import SearchInput from '@/components/ui/SearchInput';
import Field from '@/components/ui/Field';
import NativeSelect, { type NativeSelectOption } from '@/components/ui/NativeSelect';
import Button from '@/components/ui/Button';
import IconButton from '@/components/ui/IconButton';
import { CardsIcon, ListIcon } from '@/components/agenda/agendaIcons';
import { AGENDA_QUICK_FILTERS, STALE_DAYS, type AgendaBoard, type AgendaGrouping, type AgendaQuickFilter } from '@/lib/agendaBoard';
import { AGENDA_PRIORITY_FILTER_OPTIONS, AGENDA_SORT_OPTIONS, agendaTagOptions } from '@/lib/agendaTasks';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import styles from '@/styles/modules/Agenda.module.css';

const QUICK_LABELS: Record<AgendaQuickFilter, string> = { all: 'All', today: 'Today', overdue: 'Overdue', stale: 'Stale' };
const GROUP_OPTIONS: NativeSelectOption<AgendaGrouping>[] = [
  { value: 'priority', label: 'Priority' },
  { value: 'due', label: 'Due date' },
  { value: 'tag', label: 'Tag' },
  { value: 'none', label: 'None' },
];

interface AgendaFilterBarProps {
  board: AgendaBoard;
  searchRef: RefObject<HTMLInputElement | null>;
}

export default function AgendaFilterBar({ board, searchRef }: AgendaFilterBarProps) {
  const filter = useAgendaStore((s) => s.filter);
  const setFilter = useAgendaStore((s) => s.setFilter);
  const tasks = useAgendaStore((s) => s.tasks);
  const { quick, groupBy, layout, setPrefs } = useAgendaViewStore();

  // Shown once a tag exists, and while one is filtered on even if its last task is gone.
  const tagOptions = useMemo(
    () => [{ value: 'all', label: 'All' }, ...agendaTagOptions(tasks.values(), filter.tag).map((t) => ({ value: t, label: `#${t}` }))],
    [tasks, filter.tag],
  );

  return (
    <div className={styles.toolbar}>
      <SearchInput
        variant="field"
        ariaLabel="Search tasks"
        value={filter.search}
        onChange={(search) => setFilter({ search })}
        placeholder="Search tasks…"
        debounceMs={150}
        className={styles.search}
        inputRef={searchRef}
        onKeyDown={(e) => { if (e.key === 'Escape') e.currentTarget.blur(); }}
      />
      <div className={styles.quick} role="group" aria-label="Show">
        {AGENDA_QUICK_FILTERS.map((id) => (
          <Button
            key={id}
            pressed={quick === id}
            onClick={() => setPrefs({ quick: id })}
            title={id === 'stale' ? `Unchanged for ${STALE_DAYS} days or more` : undefined}
          >
            {`${QUICK_LABELS[id]} ${board.counts[id]}`}
          </Button>
        ))}
      </div>
      <Field label="Group">
        <NativeSelect value={groupBy} onChange={(next) => setPrefs({ groupBy: next })} options={GROUP_OPTIONS} />
      </Field>
      <Field label="Sort">
        <NativeSelect
          value={filter.sortBy}
          onChange={(sortBy) => { setFilter({ sortBy }); setPrefs({ sortBy }); }}
          options={AGENDA_SORT_OPTIONS}
        />
      </Field>
      {tagOptions.length > 1 && (
        <Field label="Tag">
          <NativeSelect
            className={styles.tagSelect}
            value={filter.tag}
            onChange={(tag) => { setFilter({ tag }); setPrefs({ tag }); }}
            options={tagOptions}
          />
        </Field>
      )}
      {/* Only the phone layout sets it: without this, a window made wider would hide tasks for no visible reason. */}
      {filter.priority !== 'all' && (
        <Field label="Priority">
          <NativeSelect value={filter.priority} onChange={(priority) => setFilter({ priority })} options={AGENDA_PRIORITY_FILTER_OPTIONS} />
        </Field>
      )}
      <div className={styles.quick} role="group" aria-label="Layout">
        <IconButton label="Cards" pressed={layout === 'cards'} onClick={() => setPrefs({ layout: 'cards' })}><CardsIcon /></IconButton>
        <IconButton label="List" pressed={layout === 'list'} onClick={() => setPrefs({ layout: 'list' })}><ListIcon /></IconButton>
      </div>
      <Button
        pressed={filter.showCompleted}
        onClick={() => { setFilter({ showCompleted: !filter.showCompleted }); setPrefs({ showCompleted: !filter.showCompleted }); }}
      >
        {`Done ${board.completedTasks.length}`}
      </Button>
    </div>
  );
}
