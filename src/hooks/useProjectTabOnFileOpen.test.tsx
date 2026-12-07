// Dec 4 2026: "Open in app" switches to the PROJECT tab for every kind of path, including the ones the
// always-mounted ProjectTabContainer takes and clears in the same tick (outside the session folder, folders).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { useUiStore } from '@/stores/uiStore';
import { dirLinkTarget, linkTarget, type LinkTarget } from '@/lib/filePathLink';
import { useProjectTabOnFileOpen } from './useProjectTabOnFileOpen';

vi.mock('@/components/session/ProjectTab', () => ({ default: () => <div data-testid="project-tab" /> }));
import ProjectTabContainer from '@/components/session/ProjectTabContainer';

const ROOT = '/Users/me/aasc/agent-manager';

function Panel({ onSwitch }: { onSwitch: () => void }) {
  useProjectTabOnFileOpen(onSwitch);
  return <ProjectTabContainer projectPath={ROOT} sessionId="s1" />;
}

const open = (t: LinkTarget) =>
  act(() => { useUiStore.getState().openFileInProject(t.filePath, t.projectPath, t.hostProjectPath, t.kind); });

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({ pendingFileOpen: null });
});

const KINDS: Array<[string, LinkTarget]> = [
  ['a relative path', linkTarget('./src/app.ts', ROOT)],
  ['a bare name the Mac found in the session folder', linkTarget(`${ROOT}/plan.md`, ROOT)],
  ['an absolute path inside the session folder', linkTarget(`${ROOT}/docs/x.md`, ROOT)],
  ['an absolute path outside it', linkTarget('/Users/me/Documents/aasc-migration-2026-12-04/queued-prompts-macmini.md', ROOT)],
  ['a ~ path, resolved to absolute', linkTarget('/Users/me/notes/today.md', ROOT)],
  ['a folder outside the session folder', dirLinkTarget('/Users/me/Documents/aasc-migration-2026-12-04', ROOT)],
  ['the session folder itself', dirLinkTarget(ROOT, ROOT)],
];

describe('useProjectTabOnFileOpen', () => {
  it.each(KINDS)('switches to PROJECT for %s', async (_name, target) => {
    const onSwitch = vi.fn();
    render(<Panel onSwitch={onSwitch} />);
    await new Promise((r) => setTimeout(r, 5)); // the container's mount-time check runs first
    open(target);
    expect(onSwitch).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(useUiStore.getState().pendingFileOpen).toBeNull()); // the container took it
  });

  it('switches again on a second click of the same outside file', async () => {
    const onSwitch = vi.fn();
    render(<Panel onSwitch={onSwitch} />);
    const t = linkTarget('/Users/me/Documents/x.md', ROOT);
    open(t);
    await vi.waitFor(() => expect(useUiStore.getState().pendingFileOpen).toBeNull());
    open(t);
    expect(onSwitch).toHaveBeenCalledTimes(2);
  });

  it('switches for a request already waiting when the panel mounts', () => {
    useUiStore.getState().openFileInProject('a.md', ROOT);
    const onSwitch = vi.fn();
    render(<Panel onSwitch={onSwitch} />);
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the request is cleared', () => {
    const onSwitch = vi.fn();
    render(<Panel onSwitch={onSwitch} />);
    act(() => { useUiStore.getState().clearPendingFileOpen(); });
    expect(onSwitch).not.toHaveBeenCalled();
  });
});
