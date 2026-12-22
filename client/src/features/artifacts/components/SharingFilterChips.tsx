import type { ReactElement } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';

import type { SharingFilter, SharingValue } from '../logic/list';
import { sharingChoices } from '../logic/list';

interface SharingFilterChipsProps {
  readonly picked: SharingFilter;
  readonly onPickedChange: (picked: SharingFilter) => void;
  readonly countOf: ((value: SharingValue) => number) | null;
}

export const SharingFilterChips = ({
  picked,
  onPickedChange,
  countOf,
}: SharingFilterChipsProps): ReactElement => (
  <div
    role="group"
    aria-label="Sharing, pick any"
    className="flex flex-none items-center gap-1.5 overflow-x-auto px-5 py-2.5 max-sm:px-4"
  >
    <span className="mr-1 text-small whitespace-nowrap text-dim">Sharing</span>
    {sharingChoices.map((choice) => (
      <FilterChip
        key={choice.value}
        framed
        multiSelect
        pressed={picked.has(choice.value)}
        onPressedChange={(pressed) => {
          const next = new Set(picked);
          if (pressed) {
            next.add(choice.value);
          } else {
            next.delete(choice.value);
          }
          onPickedChange(next);
        }}
        disabled={countOf === null}
        className="max-sm:min-h-11"
        {...(countOf === null ? {} : { count: countOf(choice.value) })}
      >
        {choice.label}
      </FilterChip>
    ))}
    {picked.size === 0 ? null : (
      <button
        type="button"
        onClick={() => onPickedChange(new Set())}
        className="cursor-pointer border-0 bg-transparent px-1 py-1.5 text-label whitespace-nowrap text-fg underline decoration-acc-edge underline-offset-[3px] max-sm:min-h-11"
      >
        Clear
      </button>
    )}
  </div>
);
