/**
 * ModelEffortSheet — switch the session's model and effort from the phone
 * (AASC-42), as the CLI's own `/model <name>` and `/effort <level>`.
 *
 * In the terminal a bare `/model` or `/effort` opens a picker the phone can't
 * drive (the Mac refuses them bare: 400 needs_argument), so the choices are
 * here and the composer sends the command with its choice, as Claude's mobile
 * app does. Claude: the Mac's CLI's own `/model` list (`GET /api/claude/models`,
 * the static list until it arrives) and the effort levels.
 * Codex: its models from the Mac (`GET /api/codex/models`, live from Codex's own `model/list`),
 * each with its own reasoning levels and default from the same reply, so a model or level Codex
 * ships later shows up without an AASC update. Codex has no /effort: Apply sends one
 * `/model <id> --reasoning=<level>` (Dec 10 2026). A model Codex lists no levels for is model-only.
 *
 * Claude (Oct 2026, by request): taps only select, so a model — every row names its
 * version — and an effort are picked in one visit; Apply sends what changed, model
 * first (the composer waits for each to land before the next). Its run modes lead the sheet
 * (Dec 24 2026, RunModeSection.tsx): Apply switches the mode first, and stays open if that fails.
 */
import { useEffect, useState } from 'react';
import Button from '../kit/Button';
import type { Session } from '@/types';
import type { CodexModelOption, ListCodexModelsResponse } from '@/types/api';
import { EmptyState, ListRow, ListSection, Sheet } from '../kit';
import { SuccessIcon } from '../kit/kitIcons';
import { detectCli } from '@/lib/cliDetect';
import { formatModelLabel, modelLabelKey } from '@/lib/modelLabel';
import { resolveRuntimeDisplay } from '@/lib/sessionRuntime';
import { codexModelStepText, isModelAlias, modelStepText } from '@/lib/queueModel';
import { useClaudeModels } from '@/lib/claudeModels';
import { EFFORT_STEP_LEVELS, effortLevelSavesDefault, effortStepText } from '@/lib/queueEffort';
import type { EffortLevel } from '@/lib/queueEffort';
import { changeRunMode } from '@/lib/chat/runModeApi';
import { RUN_MODES, currentRunMode, type SwitchableMode } from '@/lib/runMode';
import { showToast } from '@/components/ui/ToastContainer';
import RunModeSection from './RunModeSection';
import styles from '@/styles/modules/mobile/ComposerSheets.module.css';

export interface ModelEffortSheetProps {
  open: boolean;
  onClose: () => void;
  session: Session;
  /** Which list leads (the one the user asked for). */
  focus?: 'model' | 'effort';
  /** The commands to send, in order: `/model sonnet`, then `/effort high` (only what changed). */
  onApply: (commands: string[]) => void;
}

const DETENTS = ['medium', 'large'] as const;

type AliasVersions = Readonly<Record<string, string>>;

/** "Newest · Opus 5.5": an alias with the version it means today (the Mac's CLI says). */
const aliasNote = (alias: string, versions: AliasVersions): string => {
  const version = versions[alias];
  return version ? `Newest · ${formatModelLabel(version)}` : 'The newest version';
};

/** What a model choice is called on Apply: an alias by today's version. */
const modelName = (model: string, versions: AliasVersions): string => formatModelLabel(versions[model] ?? model);

type CodexLoad = { models: CodexModelOption[] | null; failed: boolean };

const EFFORT_LABELS: Record<string, string> = {
  low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultracode: 'Ultracode',
  minimal: 'Minimal', none: 'None', ultra: 'Ultra',
};

/** A level's name: ours when we know it, else Codex's own word, capitalised (a level shipped later). */
const effortLabel = (level: string): string => EFFORT_LABELS[level] ?? level.charAt(0).toUpperCase() + level.slice(1);

/**
 * The level a Codex model would run at: the picked one when it offers it, else the current one
 * when it offers that, else its own default.
 */
function codexEffortFor(model: CodexModelOption | undefined, picked: string | null, current: string): string {
  const levels = model?.efforts ?? [];
  const offers = (level: string) => levels.some((e) => e.id === level);
  if (picked && offers(picked)) return picked;
  if (current && offers(current)) return current;
  return model?.defaultEffort ?? '';
}

function Check({ on }: { on: boolean }) {
  return on ? <span className={styles.check} aria-label="Current"><SuccessIcon /></span> : null;
}

export default function ModelEffortSheet({ open, onClose, session, focus = 'model', onApply }: ModelEffortSheetProps) {
  const codex = detectCli(session) === 'codex';
  const [codexLoad, setCodexLoad] = useState<CodexLoad>({ models: null, failed: false });
  const claudeModels = useClaudeModels(open && !codex);

  useEffect(() => {
    if (!open || !codex) return undefined;
    const controller = new AbortController();
    fetch('/api/codex/models', { signal: controller.signal, cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json() as Promise<ListCodexModelsResponse>;
      })
      .then((data) => setCodexLoad({ models: data.models ?? [], failed: false }))
      .catch(() => { if (!controller.signal.aborted) setCodexLoad({ models: [], failed: true }); });
    return () => controller.abort();
  }, [open, codex]);

  const currentModel = session.runtime?.launchModel ?? session.runtime?.model ?? session.model ?? '';
  const currentEffort = session.runtime?.effortAt !== undefined ? session.runtime?.effort : session.effortLevel;

  // Claude: what's picked so far (null = keep the current one). Reset each time the sheet opens.
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const [pickedEffort, setPickedEffort] = useState<string | null>(null);
  const [pickedMode, setPickedMode] = useState<SwitchableMode | null>(null);
  const [switching, setSwitching] = useState(false);
  // The fixed versions start open when the session runs one, so its tick is in view.
  const runsPinned = currentModel !== '' && !isModelAlias(currentModel);
  const [showPinned, setShowPinned] = useState(runsPinned);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) { setPickedModel(null); setPickedEffort(null); setPickedMode(null); setShowPinned(runsPinned); }
  }

  if (codex) {
    const models = codexLoad.models;
    const listed = models && !codexLoad.failed && models.length > 0 ? models : null;
    const model = pickedModel ?? currentModel;
    const entry = listed?.find((m) => m.id === model);
    const currentLevel = currentEffort ?? '';
    const level = codexEffortFor(entry, pickedEffort, currentLevel);
    const modelChanged = pickedModel !== null && pickedModel !== currentModel;
    const levelChanged = level !== '' && level !== currentLevel;
    const changed = modelChanged || levelChanged;
    const applyCodex = () => {
      if (!changed) return;
      onClose();
      // A new model carries its level along (Codex would otherwise keep or reset it on its own terms).
      onApply([codexModelStepText(modelChanged ? model : null, level || null)]);
    };
    const codexFooter = listed ? (
      <div className={styles.applyBar}>
        <Button variant="primary" block onClick={applyCodex} disabledReason={changed ? undefined : 'Pick a model or an effort to change'}>
          {changed ? `Apply · ${[entry?.displayName ?? model, level ? effortLabel(level) : ''].filter(Boolean).join(' · ')}` : 'Apply'}
        </Button>
      </div>
    ) : undefined;
    const running = resolveRuntimeDisplay(session);
    const now = running ? `Now ${[running.model, running.effort ? `effort ${running.effort}` : ''].filter(Boolean).join(' · ')}` : null;
    return (
      <Sheet open={open} onClose={onClose} title={focus === 'effort' ? 'Effort and model' : 'Model and effort'} detents={DETENTS} initialDetent="large" testId="model-sheet" footer={codexFooter}>
        {!models ? (
          <EmptyState live title="Loading Codex’s models…" />
        ) : !listed ? (
          <EmptyState title="No models" message="Your Mac couldn’t list Codex’s models. Try again, or use the Terminal tab." />
        ) : (
          <>
            {now && <p className={styles.note}>{now}</p>}
            <ListSection header="Model">
              {listed.map((m) => (
                <ListRow
                  key={m.id}
                  title={m.displayName}
                  subtitle={m.isDefault ? `Recommended${m.description ? ` · ${m.description}` : ''}` : m.description || undefined}
                  trailing={<Check on={m.id === model} />}
                  onClick={() => setPickedModel(m.id)}
                  tall={!!m.description || m.isDefault}
                />
              ))}
            </ListSection>
            {entry?.efforts && entry.efforts.length > 0 && (
              <ListSection header="Effort" footer="Higher effort thinks longer and uses more of your plan. Applies to this session only.">
                {entry.efforts.map((e) => (
                  <ListRow
                    key={e.id}
                    title={effortLabel(e.id)}
                    subtitle={[e.id === entry.defaultEffort ? 'Default' : '', e.description].filter(Boolean).join(' · ') || undefined}
                    trailing={<Check on={e.id === level} />}
                    onClick={() => setPickedEffort(e.id)}
                  />
                ))}
              </ListSection>
            )}
          </>
        )}
      </Sheet>
    );
  }

  const aliases = claudeModels.options.filter((m) => isModelAlias(m));
  const pinned = claudeModels.options.filter((m) => !isModelAlias(m));
  const running = resolveRuntimeDisplay(session);
  const claude = detectCli(session) === 'claude';
  const currentMode = claude ? currentRunMode(session) : null;
  const modeName = (id: string | null) => RUN_MODES.find((m) => m.id === id)?.label ?? '';
  const nowParts = [modeName(currentMode), running?.model, running?.effort ? `effort ${running.effort}` : ''].filter(Boolean);
  const now = nowParts.length > 0 ? `Now ${nowParts.join(' · ')}` : null;

  const modeChanged = pickedMode !== null && pickedMode !== currentMode;
  const model = pickedModel ?? currentModel;
  const effort = pickedEffort ?? currentEffort ?? '';
  const modelChanged = pickedModel !== null && pickedModel !== currentModel;
  const effortChanged = pickedEffort !== null && pickedEffort !== currentEffort;
  const claudeEffort = pickedEffort as EffortLevel | null;
  const isModel = (m: string) => (isModelAlias(m) ? model === m : model !== '' && !isModelAlias(model) && modelLabelKey(m) === modelLabelKey(model));

  const apply = async () => {
    if (switching) return;
    const commands = [
      ...(modelChanged ? [modelStepText(pickedModel!)] : []),
      ...(effortChanged ? [effortStepText(claudeEffort!)] : []),
    ];
    if (commands.length === 0 && !modeChanged) return;
    if (modeChanged) {
      setSwitching(true);
      const reply = await changeRunMode(session.sessionId, pickedMode!);
      setSwitching(false);
      if (!reply.ok) { showToast(reply.error, 'error'); return; }
    }
    onClose();
    if (commands.length > 0) onApply(commands);
  };
  const changed = modeChanged || modelChanged || effortChanged;
  const applyLabel = changed
    ? `Apply · ${[modeChanged ? modeName(pickedMode) : '', modelName(model, claudeModels.aliasVersions), EFFORT_LABELS[effort] ?? effort].filter(Boolean).join(' · ')}`
    : 'Apply';

  const modelSection = (
    <ListSection key="models" header="Model">
      {aliases.map((m) => (
        <ListRow
          key={m}
          title={formatModelLabel(m)}
          subtitle={aliasNote(m, claudeModels.aliasVersions)}
          trailing={<Check on={isModel(m)} />}
          onClick={() => setPickedModel(m)}
        />
      ))}
      <ListRow
        title="Fixed versions"
        subtitle="Pin one exact version"
        value={showPinned ? 'Hide' : 'Show'}
        onClick={() => setShowPinned((v) => !v)}
      />
    </ListSection>
  );
  const pinnedSection = showPinned ? (
    <ListSection key="pinned" label="Fixed versions">
      {pinned.map((m) => (
        <ListRow
          key={m}
          title={formatModelLabel(m)}
          trailing={<Check on={isModel(m)} />}
          onClick={() => setPickedModel(m)}
        />
      ))}
    </ListSection>
  ) : null;
  const effortSection = (
    <ListSection key="effort" header="Effort" footer="Higher effort thinks longer and uses more of your plan.">
      {EFFORT_STEP_LEVELS.map((level) => (
        <ListRow
          key={level}
          title={EFFORT_LABELS[level] ?? level}
          subtitle={effortLevelSavesDefault(level) ? 'Also your default for new sessions' : 'This session only'}
          trailing={<Check on={effort === level} />}
          onClick={() => setPickedEffort(level)}
        />
      ))}
    </ListSection>
  );
  const footer = (
    <div className={styles.applyBar}>
      <Button
        variant="primary"
        block
        onClick={() => void apply()}
        loading={switching}
        disabledReason={changed ? undefined : claude ? 'Pick a mode, a model or an effort to change' : 'Pick a model or an effort to change'}
      >
        {applyLabel}
      </Button>
    </div>
  );

  return (
    <Sheet open={open} onClose={onClose} title={claude ? 'Run mode, model and effort' : 'Model and effort'} detents={DETENTS} initialDetent="large" testId="model-sheet" footer={footer}>
      {now && <p className={styles.note}>{now}</p>}
      {claude && (
        <RunModeSection
          sessionId={session.sessionId}
          mode={pickedMode ?? currentMode}
          current={currentMode}
          onPick={setPickedMode}
          onRestarted={onClose}
        />
      )}
      {focus === 'effort' ? <>{effortSection}{modelSection}{pinnedSection}</> : <>{modelSection}{pinnedSection}{effortSection}</>}
    </Sheet>
  );
}
