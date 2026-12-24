/** A row that shows the chosen value and opens a sheet of choices (More → Your Mac, Dec 24 2026). */
import { useState } from 'react';
import { ListRow, ListSection, Sheet } from '../kit';

const FIT = ['fit', 'large'] as const;

export interface Choice<T extends string> { value: T; label: string }

export default function ChoiceRow<T extends string>({ title, choices, value, onChoose, name = title }: {
  title: string; choices: readonly Choice<T>[]; value: T; onChoose: (value: T) => void;
  /** What a screen reader and the sheet call it, when the title alone needs its context. */
  name?: string;
}) {
  const [open, setOpen] = useState(false);
  const chosen = choices.find((c) => c.value === value)?.label ?? value;
  // A long choice goes under the title, where it wraps instead of being cut.
  const beside = title.length + chosen.length <= 28;
  return (
    <>
      <ListRow title={title} value={beside ? chosen : undefined} subtitle={beside ? undefined : chosen} chevron ariaLabel={`${name}, ${chosen}`} onClick={() => setOpen(true)} />
      <Sheet open={open} onClose={() => setOpen(false)} title={name} detents={FIT}>
        <ListSection label={name}>
          {choices.map((c) => (
            <ListRow
              key={c.value}
              title={c.label}
              value={c.value === value ? 'Selected' : undefined}
              ariaLabel={`${c.label}${c.value === value ? ', selected' : ''}`}
              onClick={() => { setOpen(false); if (c.value !== value) onChoose(c.value); }}
            />
          ))}
        </ListSection>
      </Sheet>
    </>
  );
}
