/**
 * ProjectFilterBar — the Projects tab's one row of filters (Oct 29 2026), in the Library's shape
 * (FilterBar): search, ♥ Favourites and a Tags menu whose choices show under the row as removable
 * chips, so a hidden filter never explains a short list by itself. ♥ and Tags are left out while
 * AASC Cloud keeps no project tags, and all of them while nothing is listed. Then the List / Cards
 * switch, and the row ends with the tab's one action, Add a GitHub link. The search field says how many
 * projects there are, and a filter says how many it leaves (Dec 30 2026: a heading repeated the tab).
 */
import type { ReactNode } from 'react';
import type { ProjectViewMode } from '@/stores/uiStore';
import { cloudCount } from '@/lib/cloudFormat';
import Button from '@/components/ui/Button';
import { HeartIcon } from '@/components/ui/icons';
import Menu from '@/components/ui/Menu';
import SearchInput from '@/components/ui/SearchInput';
import ViewModeSwitch from '@/components/ui/ViewModeSwitch';
import res from '@/styles/modules/Resources.module.css';
import lib from '@/styles/modules/ResourceLibrary.module.css';

export default function ProjectFilterBar({
  total,
  shown,
  query,
  onQuery,
  withMeta,
  favOnly,
  onFav,
  tags,
  tagChoices,
  onTag,
  onClearTags,
  view,
  onView,
  children,
}: {
  /** Projects listed before any filter. With none there is nothing to search or filter. */
  total: number;
  /** How many the filters leave; null while none is on. */
  shown: number | null;
  query: string;
  onQuery: (query: string) => void;
  /** AASC Cloud keeps project ♥ and tags. */
  withMeta: boolean;
  favOnly: boolean;
  onFav: () => void;
  tags: readonly string[];
  tagChoices: readonly { tag: string; count: number }[];
  onTag: (tag: string) => void;
  onClearTags: () => void;
  /** Rows or cards (uiStore's projectViewMode). */
  view: ProjectViewMode;
  onView: (view: ProjectViewMode) => void;
  /** The row's action, after the filters. */
  children?: ReactNode;
}) {
  if (total === 0) return <div className={res.filters}>{children}</div>;
  return (
    <>
      <div className={res.filters}>
        <SearchInput
          variant="field"
          className={res.search}
          value={query}
          onChange={onQuery}
          debounceMs={150}
          placeholder={`Search ${cloudCount(total, 'project')} by name, folder, repository or tag…`}
          ariaLabel="Search projects"
        />
        <span className={res.matchCount} role="status">
          {shown === null ? '' : `${shown} of ${total}`}
        </span>
        {withMeta && (
          <Button pressed={favOnly} icon={<HeartIcon filled={favOnly} />} onClick={onFav}>
            Favourites
          </Button>
        )}
        {withMeta && tagChoices.length > 0 && (
          <Menu
            label="Tags"
            triggerLabel={tags.length > 0 ? `Tags, ${tags.length} on` : 'Tags'}
            triggerText={tags.length > 0 ? `Tags · ${tags.length}` : 'Tags'}
            active={tags.length > 0}
            size="md"
            align="end"
            sections={[
              {
                id: 'tags',
                items: tagChoices.map(({ tag, count }) => ({
                  kind: 'checkbox' as const,
                  id: `tag:${tag}`,
                  label: `#${tag} · ${count}`,
                  checked: tags.includes(tag),
                  onSelect: () => onTag(tag),
                })),
              },
            ]}
          />
        )}
        <ViewModeSwitch value={view} onChange={onView} />
        {children}
      </div>
      {withMeta && tags.length > 0 && (
        <div className={lib.activeFilters} role="group" aria-label="Tags that are on">
          {tags.map((tag) => (
            <Button
              key={tag}
              size="sm"
              onClick={() => onTag(tag)}
              aria-label={`Remove the #${tag} filter`}
            >
              #{tag} <span aria-hidden="true">✕</span>
            </Button>
          ))}
          {tags.length > 1 && (
            <Button size="sm" variant="quiet" onClick={onClearTags}>
              Clear these
            </Button>
          )}
        </div>
      )}
    </>
  );
}
