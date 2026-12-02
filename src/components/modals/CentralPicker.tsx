/**
 * CentralPicker — the "Central session" field of the two New Session forms: Off, or the scope the new
 * session's central will have (server/mcp). A central is an agent that reads (and later drives) other
 * sessions through AASC's MCP server; a room or project
 * has one, and several global ones run at once, each with its own name.
 *
 *   Off · Global (every session) · This room (the room picked in the form) · This project (its folder)
 *
 * "This room" and "This project" are offered only when the form has a room or a folder, and a scope that
 * already has a central is greyed out with a hint instead of failing at launch (the live list comes from
 * `mcpStore`). The select shows `effectiveChoice`, so a choice the form no longer supports, or a scope
 * taken since, reads Off, which is what `centralRequestFor` will send. Without a dashboard password, a
 * central can also reach /api directly (the server's rules only bind /mcp), and the field says so.
 *
 * The room's name comes from the room store; the form owns which room and folder it is for.
 */
import { useId } from 'react';
import Field from '@/components/ui/Field';
import NativeSelect, { type NativeSelectOption } from '@/components/ui/NativeSelect';
import TextInput from '@/components/ui/TextInput';
import { CENTRAL_NAME_MAX } from '@/lib/centralName';
import { useMcpStore } from '@/stores/mcpStore';
import { useRoomStore } from '@/stores/roomStore';
import {
  centralChoiceHint,
  centralNameProblem,
  runningGlobalsLine,
  choiceAvailability,
  effectiveChoice,
  type CentralChoice,
} from '@/lib/centralChoice';
import styles from '@/styles/modules/CentralPicker.module.css';

export interface CentralPickerProps {
  value: CentralChoice;
  onChange: (value: CentralChoice) => void;
  /** The room the new session will join (the form's own Room field). "This room" is offered only with one. */
  roomId?: string | null;
  /** The folder it starts in. "This project" is offered only with one. */
  folder?: string | null;
  /** Is a dashboard password set? null or undefined while unknown: no warning on a guess. */
  passwordEnabled?: boolean | null;
  /** For the form the picker sits in (its spacing). */
  className?: string;
  /** A global central's name. Left out (the Lite form): no field, and the server names it. */
  name?: string;
  onNameChange?: (name: string) => void;
}

const LABELS: Record<CentralChoice, string> = {
  off: 'Off',
  global: 'Global',
  room: 'This room',
  project: 'This project',
};

const TAKEN_HINTS: Record<Exclude<CentralChoice, 'off' | 'global'>, string> = {
  room: 'A central is already running for this room.',
  project: 'A central is already running for this project.',
};

/** Said without a password: the picker does not hide the setting, it names it. */
export const NO_PASSWORD_WARNING = 'No dashboard password: a central can also reach /api directly.';

const SCOPES: readonly Exclude<CentralChoice, 'off'>[] = ['global', 'room', 'project'];

export default function CentralPicker({
  value,
  onChange,
  roomId,
  folder,
  passwordEnabled,
  className,
  name,
  onNameChange,
}: CentralPickerProps) {
  const id = useId();
  const centrals = useMcpStore((s) => s.centrals);
  const roomName = useRoomStore((s) => (roomId ? s.rooms.find((r) => r.id === roomId)?.name : undefined));

  const ctx = { roomId, folder, centrals };
  const shown = effectiveChoice(value, ctx);
  const availability = SCOPES.map((kind) => [kind, choiceAvailability(kind, ctx)] as const);

  const options: NativeSelectOption<CentralChoice>[] = [
    { value: 'off', label: LABELS.off },
    ...availability
      .filter(([, state]) => state !== 'absent')
      .map(([kind, state]) => ({ value: kind, label: LABELS[kind], disabled: state === 'taken' })),
  ];
  // Several global centrals run at once: a global scope is never taken.
  const taken = availability.flatMap(([kind, state]) => (state === 'taken' && kind !== 'global' ? [kind] : []));
  const asksName = shown === 'global' && onNameChange !== undefined;
  const problem = asksName && (name ?? '').trim() !== '' ? centralNameProblem(name ?? '', centrals) : null;
  const running = shown === 'global' ? runningGlobalsLine(centrals) : null;
  const hint = centralChoiceHint(shown, { roomName, folder });

  const hintId = `${id}-hint`;
  const warningId = `${id}-warning`;
  const describedBy =
    [
      hint ? hintId : null,
      ...taken.map((kind) => `${id}-taken-${kind}`),
      passwordEnabled === false ? warningId : null,
    ]
      .filter((part): part is string => part !== null)
      .join(' ') || undefined;

  return (
    <div className={className ? `${styles.picker} ${className}` : styles.picker}>
      <Field label="Central session" className={styles.field}>
        <NativeSelect
          value={shown}
          onChange={onChange}
          options={options}
          className={styles.select}
          aria-describedby={describedBy}
        />
      </Field>
      {asksName && (
        <Field label="Name" className={styles.field}>
          <TextInput
            value={name ?? ''}
            onChange={(e) => onNameChange?.(e.target.value)}
            maxLength={CENTRAL_NAME_MAX}
            required
            placeholder="Research"
            className={styles.select}
            aria-invalid={problem !== null}
            aria-describedby={problem !== null ? `${id}-name` : undefined}
          />
        </Field>
      )}
      {problem && <p id={`${id}-name`} role="alert" className={styles.warning}>{problem}</p>}
      {running && !problem && <p className={styles.hint}>{running}</p>}
      {hint && (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      )}
      {taken.map((kind) => (
        <p key={kind} id={`${id}-taken-${kind}`} className={styles.hint}>
          {TAKEN_HINTS[kind]}
        </p>
      ))}
      {passwordEnabled === false && (
        <p id={warningId} className={styles.warning}>
          {NO_PASSWORD_WARNING}
        </p>
      )}
    </div>
  );
}
