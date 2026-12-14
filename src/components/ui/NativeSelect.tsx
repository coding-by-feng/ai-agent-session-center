/**
 * NativeSelect — a styled native <select> for toolbars and forms.
 *
 *   <Field label="Priority">
 *     <NativeSelect value={priority} onChange={setPriority} options={PRIORITY_OPTIONS} />
 *   </Field>
 *
 * Why native rather than the custom `Select`: the OS menu is always inside the
 * viewport (no flip or clamp to get wrong), type-ahead and keyboard work for
 * free, and a wrapping <label> can name it — the custom Select's trigger is a
 * button, and a label around it re-clicks the trigger whenever an option is
 * picked, reopening the list. The custom `Select` stays for places that need
 * themed option rows (settings, modals).
 *
 * `onChange` hands back the typed value, not the event.
 */
import type { ComponentPropsWithRef } from 'react';
import styles from '@/styles/modules/FormControl.module.css';

export interface NativeSelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
  /**
   * Shown under this heading (an <optgroup>, Dec 8 2026). Consecutive options with the same group share one;
   * options without one stay at the top level.
   */
  group?: string;
}

type Run<T extends string> = { group: string | undefined; items: Array<{ option: NativeSelectOption<T>; index: number }> };

/** Consecutive options with the same `group`, in order. */
function runsOf<T extends string>(options: readonly NativeSelectOption<T>[]): Run<T>[] {
  const runs: Run<T>[] = [];
  options.forEach((option, index) => {
    const last = runs.at(-1);
    if (last && last.group === option.group) runs[runs.length - 1] = { ...last, items: [...last.items, { option, index }] };
    else runs.push({ group: option.group, items: [{ option, index }] });
  });
  return runs;
}

export interface NativeSelectProps<T extends string = string>
  extends Omit<ComponentPropsWithRef<'select'>, 'value' | 'defaultValue' | 'onChange' | 'children'> {
  value: T;
  onChange: (value: T) => void;
  options: readonly NativeSelectOption<T>[];
}

export default function NativeSelect<T extends string = string>({
  value,
  onChange,
  options,
  className,
  ...rest
}: NativeSelectProps<T>) {
  const cls = [styles.control, styles.select, className].filter(Boolean).join(' ');
  return (
    <select {...rest} className={cls} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {/* Keyed by position too: two options sharing a value (bad data, e.g. a
          project recorded under two names) must not collide as React keys. */}
      {runsOf(options).map((run) => {
        const items = run.items.map(({ option: o, index: i }) => (
          <option key={`${i}:${o.value}`} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ));
        return run.group === undefined
          ? items
          : <optgroup key={`group:${run.items[0].index}`} label={run.group}>{items}</optgroup>;
      })}
    </select>
  );
}
