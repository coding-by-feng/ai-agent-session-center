/**
 * MacSettingsScreen — More → Your Mac → Settings (Dec 24 2026): what the Mac's own Settings page decides for every
 * device: keep awake, sleep of idle sessions, alert levels, calls, restart after an agent update. Needs Full control.
 * API keys, sharing, the password and hooks stay on the Mac.
 */
import { useCallback, useEffect, useState } from 'react';
import { EmptyState, ListRow, ListSection, Screen, Sheet } from '../kit';
import { FullControlGate } from '../FullControlCard';
import ChoiceRow, { type Choice } from './ChoiceRow';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { usePhoneNavStore } from '@/stores/phoneNavStore';
import { showToast } from '@/components/ui/ToastContainer';
import {
  ALERT_LEVELS, ALERT_LEVEL_LABEL, REPEAT_MINUTES, type AlertConfig, type AlertLevel, type AlertLevelOutputs, type AlertNotify, type AlertSound, type CardEffect,
} from '@/lib/attention';
import { SLEEP_CHOICES, sleepChoiceLabel } from '@/lib/sessionSleepChoices';
import {
  ALERT_TABLE, CALL_SETTINGS, KEEP_AWAKE, SESSION_SLEEP, UPDATE_RESTART, useMacSetting, type CallSettings,
} from '@/lib/macSettings';

const LARGE = ['large'] as const;
const KEEP_AWAKE_CHOICES = [
  { value: 'off', label: 'Off' }, { value: 'busy', label: 'While an agent is busy' }, { value: 'always', label: 'Always, while AASC runs' },
] as const;
const SLEEP: readonly Choice<string>[] = SLEEP_CHOICES.map((m) => ({ value: String(m), label: sleepChoiceLabel(m) }));
const SOUNDS: readonly Choice<AlertSound>[] = [{ value: 'none', label: 'Off' }, { value: 'normal', label: 'Normal' }, { value: 'loud', label: 'Loud' }];
const NOTIFY: readonly Choice<AlertNotify>[] = [
  { value: 'none', label: 'Off' }, { value: 'proceed', label: 'Proceed asks' }, { value: 'all', label: 'Every moment' },
];
const CARD: readonly Choice<CardEffect>[] = [
  { value: 'off', label: 'Off' }, { value: 'shake', label: 'Shake and glow' }, { value: 'robot', label: 'Shake, robot and glow' },
];
const LEVELS: readonly Choice<AlertLevel>[] = ALERT_LEVELS.map((value) => ({ value, label: ALERT_LEVEL_LABEL[value] }));
const LANGUAGES: readonly Choice<CallSettings['language']>[] = [
  { value: 'auto', label: 'Detect it' }, { value: 'en', label: 'English' }, { value: 'zh', label: 'Chinese (with English terms)' },
];
const VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Leda', 'Orus', 'Zephyr'];
const minutes = (m: number): string => (m === 0 ? 'Off' : `${m} min`);
const withCurrent = <T,>(all: readonly T[], now: T): T[] => (all.includes(now) ? [...all] : [now, ...all]);

function levelLine(o: AlertLevelOutputs): string {
  const on = [
    o.sound !== 'none' && (o.sound === 'loud' ? 'loud sound' : 'sound'), o.notify !== 'none' && 'notification', o.push && 'phone push',
    o.card === 'robot' ? 'card shakes, robot' : o.card === 'shake' && 'card shakes', o.repeatMin > 0 && `every ${o.repeatMin} min`,
  ].filter(Boolean).join(', ');
  return on ? on[0].toUpperCase() + on.slice(1) : o.hint ? 'Only in the bell' : 'Nothing';
}

function LevelSheet({ level, table, onSave, onClose }: {
  level: AlertLevel; table: AlertConfig; onSave: (next: AlertConfig) => void; onClose: () => void;
}) {
  const out = table.levels[level];
  const name = ALERT_LEVEL_LABEL[level];
  const set = (patch: Partial<AlertLevelOutputs>) => onSave({ ...table, levels: { ...table.levels, [level]: { ...out, ...patch } } });
  const repeats = withCurrent<number>(REPEAT_MINUTES, out.repeatMin).map((m) => ({ value: String(m), label: minutes(m) }));
  return (
    <Sheet open onClose={onClose} title={name} detents={LARGE}>
      <ListSection label={name}>
        <ChoiceRow title="Sound" name={`${name}: sound`} choices={SOUNDS} value={out.sound} onChoose={(sound) => set({ sound })} />
        <ChoiceRow title="Notification" name={`${name}: notification`} choices={NOTIFY} value={out.notify} onChoose={(notify) => set({ notify })} />
        <ListRow title="Phone push" toggle={{ checked: out.push, onChange: (push) => set({ push }) }} />
        <ChoiceRow title="Card effect" name={`${name}: card effect`} choices={CARD} value={out.card} onChoose={(card) => set({ card, glow: card !== 'off' })} />
        <ChoiceRow title="Repeat" name={`${name}: repeat`} choices={repeats} value={String(out.repeatMin)} onChoose={(m) => set({ repeatMin: Number(m) })} />
      </ListSection>
    </Sheet>
  );
}

function AlertLevels({ onError }: { onError: (message: string) => void }) {
  const { value: table, save } = useMacSetting(ALERT_TABLE, onError);
  // The Sessions list reads it too: a change here shows there at once.
  useEffect(() => { if (table) useAlertConfigStore.setState({ config: table, loaded: true }); }, [table]);
  const [open, setOpen] = useState<AlertLevel | null>(null);
  if (!table) return null;
  const saveTable = (next: AlertConfig) => void save(next);
  return (
    <ListSection header="Alert levels" footer="The default is for sessions and rooms without their own level.">
      <ChoiceRow title="Default level" choices={LEVELS} value={table.defaultLevel} onChoose={(defaultLevel) => saveTable({ ...table, defaultLevel })} />
      {ALERT_LEVELS.map((level) => (
        level === 'silent'
          ? <ListRow key={level} title={ALERT_LEVEL_LABEL[level]} subtitle={levelLine(table.levels[level])} />
          : <ListRow key={level} title={ALERT_LEVEL_LABEL[level]} subtitle={levelLine(table.levels[level])} chevron onClick={() => setOpen(level)} />
      ))}
      {open && <LevelSheet level={open} table={table} onSave={saveTable} onClose={() => setOpen(null)} />}
    </ListSection>
  );
}

function Calls({ onError }: { onError: (message: string) => void }) {
  const { value: calls, save } = useMacSetting(CALL_SETTINGS, onError);
  if (!calls) return null;
  const voices = withCurrent(VOICES, calls.voice).map((v) => ({ value: v, label: v }));
  return (
    <ListSection header="Voice calls" footer="Add or remove API keys on your Mac.">
      <ListRow title="Key for calls" value={calls.configured ? 'Set' : 'Not set'} />
      <ListRow title="Key for dictation" value={calls.dictationConfigured ? 'Set' : 'Not set'} />
      <ChoiceRow title="Voice" choices={voices} value={calls.voice} onChoose={(voice) => void save({ voice })} />
      <ChoiceRow title="Language you speak" choices={LANGUAGES} value={calls.language} onChoose={(language) => void save({ language })} />
      <ListRow
        title="Learn my project words"
        subtitle="From the prompts you type. Only the words are sent."
        toggle={{ checked: calls.vocabularyFromPrompts, onChange: (vocabularyFromPrompts) => void save({ vocabularyFromPrompts }) }}
      />
    </ListSection>
  );
}

function MacSettings() {
  const onError = useCallback((message: string) => showToast(message, 'error'), []);
  const awake = useMacSetting(KEEP_AWAKE, onError);
  const sleep = useMacSetting(SESSION_SLEEP, onError);
  const restart = useMacSetting(UPDATE_RESTART, onError);
  if (awake.failed && sleep.failed && restart.failed) {
    return <EmptyState title="Couldn’t read the settings" message="Check the connection to your Mac, then open this page again." />;
  }
  return (
    <>
      {awake.value && (
        <ListSection header="Power" footer="Keeps your Mac reachable. The screen can still turn off, and a closed laptop on battery may still sleep.">
          <ChoiceRow title="Keep awake" choices={KEEP_AWAKE_CHOICES} value={awake.value.mode} onChoose={(mode) => void awake.save({ mode })} />
        </ListSection>
      )}
      {(sleep.value || restart.value) && (
        <ListSection header="Agents" footer="A sleeping session keeps its card. Open it to resume.">
          {sleep.value && (
            <ChoiceRow
              title="Sleep idle sessions" choices={SLEEP} value={String(sleep.value.idleMinutes)}
              onChoose={(m) => void sleep.save({ idleMinutes: Number(m) })}
            />
          )}
          {restart.value && (
            <ListRow
              title="Restart after an update"
              subtitle="Idle sessions restart when Claude Code has updated"
              toggle={{ checked: restart.value.enabled, onChange: (enabled) => void restart.save({ enabled }) }}
            />
          )}
        </ListSection>
      )}
      <AlertLevels onError={onError} />
      <Calls onError={onError} />
    </>
  );
}

export default function MacSettingsScreen() {
  const pop = usePhoneNavStore((s) => s.pop);
  return (
    <Screen title="Mac settings" onBack={pop} backLabel="Back to More" testId="phone-mac-settings">
      <FullControlGate><MacSettings /></FullControlGate>
    </Screen>
  );
}
