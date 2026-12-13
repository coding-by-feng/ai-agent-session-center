/**
 * CentralPicker — the "Central session" field of the two New Session forms: Off, or the scope the new
 * session's central will have (server/mcp). A central is an agent that reads (and later drives) other
 * sessions through AASC's MCP server; a room or project
 * has one, and several global ones run at once, each with its own name.
 *
 *   Off · Global (every session) · This room (the room picked in the form) · This project (its folder)
 *
 * "This room" and "This project" are offered only when the form has a room or a folder, and a scope that
 * already has a central is greyed out and marked "(running)" instead of failing at launch (the live list comes
 * from `mcpStore`). The select shows `effectiveChoice`, so a choice the form no longer supports, or a scope
 * taken since, reads Off, which is what `centralRequestFor` will send. Without a dashboard password, a
 * central can also reach /api directly (the server's rules only bind /mcp), and the field says so.
 *
 * Dec 13 2026: the field is the select alone. No name field (a global central takes the session's title, as
 * the server already did for an unnamed one) and no lines repeating what the choice says (what it reaches,
 * which globals run, which scope is taken). The no-password warning stays: it is a disclosure.
 */
import { useId } from 'react';
import Field from '@/components/ui/Field';
import NativeSelect, { type NativeSelectOption } from '@/components/ui/NativeSelect';
import { useMcpStore } from '@/stores/mcpStore';
import { choiceAvailability, effectiveChoice, type CentralChoice } from '@/lib/centralChoice';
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
}

const LABELS: Record<CentralChoice, string> = {
  off: 'Off',
  global: 'Global',
  room: 'This room',
  project: 'This project',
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
}: CentralPickerProps) {
  const id = useId();
  const centrals = useMcpStore((s) => s.centrals);

  const ctx = { roomId, folder, centrals };
  const shown = effectiveChoice(value, ctx);
  // Several global centrals run at once: a global scope is never taken.
  const options: NativeSelectOption<CentralChoice>[] = [
    { value: 'off', label: LABELS.off },
    ...SCOPES.map((kind) => [kind, choiceAvailability(kind, ctx)] as const)
      .filter(([, state]) => state !== 'absent')
      .map(([kind, state]) => ({
        value: kind,
        label: state === 'taken' ? `${LABELS[kind]} (running)` : LABELS[kind],
        disabled: state === 'taken',
      })),
  ];
  const warningId = `${id}-warning`;

  return (
    <div className={className ? `${styles.picker} ${className}` : styles.picker}>
      <Field label="Central session" className={styles.field}>
        <NativeSelect
          value={shown}
          onChange={onChange}
          options={options}
          className={styles.select}
          aria-describedby={passwordEnabled === false ? warningId : undefined}
        />
      </Field>
      {passwordEnabled === false && (
        <p id={warningId} className={styles.warning}>
          {NO_PASSWORD_WARNING}
        </p>
      )}
    </div>
  );
}
