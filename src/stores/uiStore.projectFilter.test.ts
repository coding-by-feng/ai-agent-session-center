// The rail tag cloud's project filter and fold state (Dec 24 2026): toggled, cleared and saved like the room filter.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useUiStore } from './uiStore';

describe('uiStore project filter', () => {
  beforeEach(() => {
    localStorage.clear();
    useUiStore.setState({ selectedProjectKeys: new Set() } as never);
  });

  it('toggles a project key on and off, saving the set', () => {
    useUiStore.getState().toggleProjectFilter('localhost|/w/a');
    useUiStore.getState().toggleProjectFilter('box|/srv/b');
    expect([...useUiStore.getState().selectedProjectKeys]).toEqual(['localhost|/w/a', 'box|/srv/b']);
    expect(JSON.parse(localStorage.getItem('project-filter') ?? '[]')).toEqual(['localhost|/w/a', 'box|/srv/b']);
    useUiStore.getState().toggleProjectFilter('localhost|/w/a');
    expect([...useUiStore.getState().selectedProjectKeys]).toEqual(['box|/srv/b']);
  });

  it('clear empties the set and forgets the saved one', () => {
    useUiStore.getState().toggleProjectFilter('localhost|/w/a');
    useUiStore.getState().clearProjectFilter();
    expect(useUiStore.getState().selectedProjectKeys.size).toBe(0);
    expect(localStorage.getItem('project-filter')).toBeNull();
  });

  it('a new Set every change (subscribers re-render)', () => {
    const before = useUiStore.getState().selectedProjectKeys;
    useUiStore.getState().toggleProjectFilter('localhost|/w/a');
    expect(useUiStore.getState().selectedProjectKeys).not.toBe(before);
  });

  it('loads the saved filter and fold state on start; bad data loads as nothing', async () => {
    localStorage.setItem('project-filter', JSON.stringify(['localhost|/w/a', 7]));
    localStorage.setItem('rail-tags-open-1line', JSON.stringify({ rooms: true }));
    vi.resetModules();
    const fresh = (await import('./uiStore')).useUiStore.getState();
    expect([...fresh.selectedProjectKeys]).toEqual(['localhost|/w/a']);
    expect(fresh.railTagsOpen).toEqual({ rooms: true, projects: false });

    localStorage.setItem('project-filter', '{not json');
    localStorage.setItem('rail-tags-open-1line', '"x"');
    vi.resetModules();
    const broken = (await import('./uiStore')).useUiStore.getState();
    expect(broken.selectedProjectKeys.size).toBe(0);
    expect(broken.railTagsOpen).toEqual({ rooms: false, projects: false });
  });
});

describe('uiStore rail tag fold state', () => {
  beforeEach(() => {
    localStorage.clear();
    useUiStore.setState({ railTagsOpen: { rooms: false, projects: false } } as never);
  });

  it('opens and closes one row, remembering it', () => {
    useUiStore.getState().setRailTagsOpen('projects', true);
    expect(useUiStore.getState().railTagsOpen).toEqual({ rooms: false, projects: true });
    expect(JSON.parse(localStorage.getItem('rail-tags-open-1line') ?? '{}')).toEqual({ rooms: false, projects: true });
    useUiStore.getState().setRailTagsOpen('projects', false);
    expect(useUiStore.getState().railTagsOpen.projects).toBe(false);
  });
});
