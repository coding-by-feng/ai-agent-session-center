/**
 * AgentModelSheet — the Model and effort sheet of an OpenCode or Antigravity session (Dec 25 2026); Claude's and
 * Codex's is ModelEffortSheet. The list comes from the session's own agent, and only efforts the chosen model takes show.
 *
 * Taps select, Apply changes. Antigravity takes `/model <slug>` as a prompt, so in the middle of a turn it waits in the
 * queue, like Claude's; it also becomes agy's default. OpenCode is switched by the Mac, with nothing typed.
 *
 * These agents have no Chat on the phone, so no composer: Info → Model opens this (SessionSheets).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@/types';
import type { AgentModelOption, AgentModelsResponse } from '@/types/api';
import { agySlug } from '@/lib/agentModels';
import { fetchAgentModels, switchAgentModel } from '@/lib/chat/agentModelApi';
import { modelStepText } from '@/lib/queueModel';
import { showToast } from '@/components/ui/ToastContainer';
import { EmptyState, ListRow, ListSection, Sheet } from '../kit';
import Button from '../kit/Button';
import { SuccessIcon } from '../kit/kitIcons';
import { SearchIcon } from './chatIcons';
import { usePromptSender } from './usePromptSender';
import { effortLabel } from './effortLabel';
import styles from '@/styles/modules/mobile/ComposerSheets.module.css';

export interface AgentModelSheetProps {
  open: boolean;
  onClose: () => void;
  session: Session;
}

const DETENTS = ['medium', 'large'] as const;
/** A list longer than this gets a search box, and the effort goes above it: below, it would be out of sight. */
const SEARCH_FROM = 12;
/** OpenCode: the model's own level, no variant asked for. */
const OWN_LEVEL = '';

type Load = { data: AgentModelsResponse | null; error: string | null };
const LOADING: Load = { data: null, error: null };
/** How long agy takes to redraw its bottom line after a `/model`. */
const AGY_REDRAW_MS = 1500;
const BUSY = new Set(['working', 'prompting', 'approval', 'input']);
/** "Gemini Hydrogen · Low". */
const words = (label: string, effort: string): string => [label, effort && effortLabel(effort)].filter(Boolean).join(' · ');

const Check = ({ on }: { on: boolean }) => (on ? <span className={styles.check} aria-label="Current"><SuccessIcon /></span> : null);

/** The effort a model would run at: the picked or running one when it takes it, else its own. */
function effortFor(entry: AgentModelOption | undefined, wanted: string | null, agy: boolean): string {
  const levels = entry?.efforts ?? [];
  if (wanted !== null && (levels.includes(wanted) || (!agy && wanted === OWN_LEVEL))) return wanted;
  if (!agy || levels.length === 0) return OWN_LEVEL;
  // agy has no slug without a level for these models.
  return levels.includes('high') ? 'high' : levels[levels.length - 1];
}

function byProvider(models: readonly AgentModelOption[]): [string, AgentModelOption[]][] {
  const groups = new Map<string, AgentModelOption[]>();
  for (const m of models) groups.set(m.provider ?? '', [...(groups.get(m.provider ?? '') ?? []), m]);
  return [...groups];
}

export default function AgentModelSheet({ open, onClose, session }: AgentModelSheetProps) {
  const { sessionId } = session;
  const { sendInOrder, queue } = usePromptSender(sessionId);
  const [load, setLoad] = useState<Load>(LOADING);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const [pickedEffort, setPickedEffort] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  // Each opening reads the list again and starts with nothing picked.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) { setLoad(LOADING); setQuery(''); setPickedModel(null); setPickedEffort(null); }
  }

  useEffect(() => {
    if (!open) return undefined;
    const controller = new AbortController();
    void fetchAgentModels(sessionId, controller.signal).then((reply) => {
      if (controller.signal.aborted) return;
      setLoad(reply.ok ? { data: reply.data, error: null } : { data: null, error: reply.error });
    });
    return () => controller.abort();
  }, [open, sessionId, attempt]);

  // This opening, or null once it is dismissed: a slow switch must not close another sheet of the same session.
  const opening = useRef<object | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    opening.current = {};
    return () => { opening.current = null; };
  }, [open]);

  const { data, error } = load;
  const models = useMemo(() => data?.models ?? [], [data]);
  const shown = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return models.filter((m) => terms.every((t) => `${m.label} ${m.id}`.toLowerCase().includes(t)));
  }, [models, query]);

  const agy = data?.agent === 'antigravity';
  const current = data?.current ?? null;
  const model = pickedModel ?? current?.model ?? null;
  const entry = models.find((m) => m.id === model);
  const effort = effortFor(entry, pickedEffort ?? (current ? current.effort ?? OWN_LEVEL : null), agy);
  const changed = !!entry && (entry.id !== current?.model || effort !== (current?.effort ?? OWN_LEVEL));

  const applyAgy = async (picked: AgentModelOption) => {
    const text = modelStepText(agySlug(picked.id, effort || null));
    // A running turn or an open question would take the keys.
    const waits = BUSY.has(session.status);
    const result = waits ? await queue({ text }) : await sendInOrder([{ text }]);
    if (result.aborted) return;
    if (!result.ok) {
      showToast(result.error?.message ?? 'Antigravity may not have changed its model. Check the terminal.', 'error');
      return;
    }
    if (waits) { showToast('In the queue: it changes when this turn ends', 'info'); return; }
    // agy says nothing back: its bottom line does, and reading the list again puts that on the card.
    await new Promise((done) => setTimeout(done, AGY_REDRAW_MS));
    const now = await fetchAgentModels(sessionId);
    const took = now.ok && now.data.current?.model === picked.id && (now.data.current.effort ?? OWN_LEVEL) === effort;
    if (took) showToast(`Now ${words(picked.label, effort)}`, 'success');
    else showToast('Sent, but Antigravity doesn’t show the new model yet. Check the terminal.', 'info');
  };

  const apply = async () => {
    if (!entry || !changed || switching) return;
    if (agy) {
      onClose();
      await applyAgy(entry);
      return;
    }
    const mine = opening.current;
    setSwitching(true);
    const reply = await switchAgentModel(sessionId, entry.id, effort || null);
    setSwitching(false);
    if (!reply.ok) { showToast(reply.error, 'error'); return; }
    showToast(`Now ${words(entry.label, effort)}`, 'success');
    if (opening.current === mine) onClose();
  };

  const long = models.length > SEARCH_FROM;
  const nowLabel = models.find((m) => m.id === current?.model)?.label ?? current?.model;
  const efforts = entry && entry.efforts.length > 0 && (
    <ListSection header={long ? `Effort · ${entry.label}` : 'Effort'} footer={agy ? 'The model and effort also become your Antigravity default for new sessions.' : undefined}>
      {!agy && <ListRow title="Model’s own" trailing={<Check on={effort === OWN_LEVEL} />} onClick={() => setPickedEffort(OWN_LEVEL)} />}
      {entry.efforts.map((level) => (
        <ListRow key={level} title={effortLabel(level)} trailing={<Check on={effort === level} />} onClick={() => setPickedEffort(level)} />
      ))}
    </ListSection>
  );

  const body = error ? (
    <EmptyState
      title="No models"
      message={error}
      action={<Button onClick={() => { setLoad(LOADING); setAttempt((n) => n + 1); }}>Try again</Button>}
    />
  ) : !data ? (
    <EmptyState live title="Loading models…" />
  ) : models.length === 0 ? (
    <EmptyState title="No models" message="This agent listed none. Check that it is signed in on your Mac." />
  ) : (
    <>
      {current && <p className={styles.note}>Now {[nowLabel, current.effort && `effort ${current.effort}`].filter(Boolean).join(' · ')}</p>}
      {long && (
        <label className={styles.search}>
          <SearchIcon />
          <input
            className={styles.searchInput}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models"
            aria-label="Search models"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
          />
        </label>
      )}
      {long && efforts}
      {shown.length === 0 && <EmptyState title="Nothing matches" message={`No model has “${query.trim()}” in its name.`} />}
      {byProvider(shown).map(([provider, group]) => (
        <ListSection key={provider} header={provider ? `Model · ${provider}` : 'Model'}>
          {group.map((m) => (
            <ListRow key={m.id} title={m.label} trailing={<Check on={m.id === model} />} onClick={() => setPickedModel(m.id)} />
          ))}
        </ListSection>
      ))}
      {!long && efforts}
    </>
  );

  const footer = models.length > 0 ? (
    <div className={styles.applyBar}>
      <Button variant="primary" block onClick={() => void apply()} loading={switching} disabledReason={changed ? undefined : 'Pick a model or an effort to change'}>
        {changed ? `Apply · ${words(entry.label, effort)}` : 'Apply'}
      </Button>
    </div>
  ) : undefined;

  return (
    <Sheet open={open} onClose={onClose} title="Model and effort" detents={DETENTS} initialDetent="large" testId="model-sheet" footer={footer}>
      {body}
    </Sheet>
  );
}
