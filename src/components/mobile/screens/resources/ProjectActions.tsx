/**
 * ProjectActions — a saved project's actions on the phone (plan 16, P2, Dec 7 2026): the desktop
 * Projects row's one button (Clone, Pull or Push, from the same `projectStatus`) and its "Check
 * for changes now", run on the Mac through the desktop's own project jobs.
 *
 *   ACTIONS
 *   [ Pull ]                               ← the row's button; Open stays on the Mac
 *   [ Check for changes now ]
 *   ┌ Fast-forward checkout · Running… ┐   ← the job, read back until it ends
 *   (a refusal, in the Mac's words)
 *
 * Clone asks for the folder to put it in (the phone's folder browser: under home, nothing
 * private), then confirms the new folder's name. Pull and Push run at once, as on the desktop.
 * A finished action hands the project as it is now to `onProject`.
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Banner, Button, ConfirmSheet, ListRow, ListSection } from '../../kit';
import type { PhoneProject, PhoneProjectJob } from '@/types/phoneResources';
import { projectStateWords } from '@/lib/chat/phoneResourcesModel';
import {
  PhoneActionError, ACTION_UNREACHABLE, cloneProject, jobEnded, readProjectJob, runProjectAction,
} from '@/lib/chat/phoneProjectActions';
import styles from '@/styles/modules/mobile/Resources.module.css';

const PhoneFolderBrowser = lazy(() => import('../../PhoneFolderBrowser'));

/** How often a running job is read back. */
export const JOB_POLL_MS = 1500;

const ACTION_LABELS = { clone: 'Clone', pull: 'Pull', push: 'Push' } as const;
const JOB_STATE_WORDS: Record<PhoneProjectJob['state'], string> = {
  queued: 'Waiting…',
  running: 'Running…',
  complete: 'Done',
  partial: 'Partly done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};
// GetProjectSchema's folder name rule (src/types/cloudProjects.ts).
const FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const words = (err: unknown) => (err instanceof Error && err.message ? err.message : ACTION_UNREACHABLE);
const lastName = (path: string) => path.split('/').filter(Boolean).pop() ?? path;
const tidyHome = (path: string, home: string) => (path === home ? '~' : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

/** The job's line: its current step and state; a failed step's error under it. */
function JobRow({ job }: { job: PhoneProjectJob }) {
  const step = job.steps.find((s) => s.state === 'running' || s.state === 'failed') ?? job.steps[job.steps.length - 1];
  const failed = job.steps.find((s) => s.error);
  return (
    <ListRow
      title={step?.label ?? 'Project job'}
      value={JOB_STATE_WORDS[job.state]}
      subtitle={failed?.error}
      tall={!!failed?.error}
      testId="project-job"
    />
  );
}

export default function ProjectActions({
  project, binding, onProject,
}: { project: PhoneProject; binding: string; onProject: (p: PhoneProject) => void }) {
  const state = projectStateWords(project);
  const [busy, setBusy] = useState<'action' | 'check' | null>(null);
  const [job, setJob] = useState<PhoneProjectJob | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [target, setTarget] = useState<{ parent: string; shown: string } | null>(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  // Read the job back until it ends, then hand over the project as the Mac re-read it.
  const jobId = job && !jobEnded(job.state) ? job.id : null;
  useEffect(() => {
    if (!jobId) return;
    const ctrl = new AbortController();
    const timer = setInterval(() => {
      readProjectJob(jobId, binding, ctrl.signal).then((r) => {
        if (!live.current || !r.job) return;
        setJob(r.job);
        if (r.project) onProject(r.project);
      }).catch((err: unknown) => {
        if (ctrl.signal.aborted || !live.current) return;
        // A job read that fails stops here; the last line stays, with why.
        if (err instanceof PhoneActionError && err.status !== null) setJob(null);
        setProblem(words(err));
      });
    }, JOB_POLL_MS);
    return () => {
      clearInterval(timer);
      ctrl.abort();
    };
  }, [jobId, binding, onProject]);

  const running = busy !== null || jobId !== null;

  async function run(kind: 'pull' | 'push' | 'check') {
    setBusy(kind === 'check' ? 'check' : 'action');
    setProblem(null);
    try {
      const result = await runProjectAction(project.id, kind, binding);
      if (!live.current) return;
      if (result.job) setJob(result.job);
      if (result.project) onProject(result.project);
    } catch (err) {
      if (live.current) setProblem(words(err));
    } finally {
      if (live.current) setBusy(null);
    }
  }

  async function clone() {
    if (!target) return;
    setBusy('action');
    setProblem(null);
    try {
      const result = await cloneProject(project.id, { parentPath: target.parent, directoryName: folderName }, binding);
      if (!live.current) return;
      setTarget(null);
      if (result.job) setJob(result.job);
    } catch (err) {
      if (live.current) {
        setTarget(null);
        setProblem(words(err));
      }
    } finally {
      if (live.current) setBusy(null);
    }
  }

  const folderName = FOLDER_NAME.test(project.repo) && !project.repo.endsWith('.') ? project.repo : 'project';
  const action = state.action;
  const waitReason = state.waits ? 'An agent is working in this folder. Try again when it stops.' : undefined;

  if (!action && !state.check && !job && !problem) return null;
  return (
    <ListSection header="Actions">
      <div className={styles.actions}>
        {action && (
          <Button
            variant="primary"
            block
            loading={busy === 'action'}
            disabledReason={waitReason ?? (running && busy !== 'action' ? 'Wait for the running action to finish.' : undefined)}
            onClick={() => (action === 'clone' ? setBrowsing(true) : void run(action))}
          >
            {ACTION_LABELS[action]}
          </Button>
        )}
        {state.check && (
          <Button
            variant="secondary"
            block
            loading={busy === 'check'}
            disabledReason={running && busy !== 'check' ? 'Wait for the running action to finish.' : undefined}
            onClick={() => void run('check')}
          >
            Check for changes now
          </Button>
        )}
      </div>
      {job && <JobRow job={job} />}
      {problem && <Banner tone="error">{problem}</Banner>}

      {browsing && (
        <Suspense fallback={null}>
          <PhoneFolderBrowser
            open
            onClose={() => setBrowsing(false)}
            onPick={(path, home) => {
              setBrowsing(false);
              setTarget({ parent: path, shown: tidyHome(path, home) });
            }}
          />
        </Suspense>
      )}
      <ConfirmSheet
        open={target !== null}
        title={`Clone ${project.name}?`}
        message={target && (
          <>
            Your Mac clones github.com/{project.owner}/{project.repo} into a new folder <strong>{folderName}</strong> in{' '}
            <strong>{lastName(target.shown)}</strong>.
            <span className={styles.fieldValue}> {target.shown}/{folderName}</span>
          </>
        )}
        confirmLabel="Clone here"
        busy={busy === 'action'}
        onConfirm={() => void clone()}
        onCancel={() => setTarget(null)}
      />
    </ListSection>
  );
}
