import type { AgentUsageRow } from '@shared/validation/UsageStats';
import type { ReactElement, ReactNode } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';

import type { AgentFilter } from '../logic/agents';
import { passesAgentFilter } from '../logic/agents';
import type { ChipLabel } from '../logic/lenses';

/*
 * The filter chips under the toolbar (docs/mockups/usage.html, the filter row), each with the count of
 * rows it keeps. On a phone the row scrolls sideways inside itself and every chip is 40px tall.
 */

const Row = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div
    role="group"
    aria-label="Filter"
    className="flex flex-wrap gap-0.5 px-[18px] pb-2.5 max-[700px]:[scrollbar-width:none] max-[700px]:flex-nowrap max-[700px]:overflow-x-auto max-[700px]:px-3.5 max-[700px]:pb-2"
  >
    {children}
  </div>
);

const chipClass =
  'max-[700px]:inline-flex max-[700px]:min-h-10 max-[700px]:flex-none max-[700px]:items-center';

const modelChips: ReadonlyArray<{ value: AgentFilter; label: string; tip?: string }> = [
  { value: 'all', label: 'All' },
  {
    value: 'reviewers',
    label: 'Reviewers and verifiers',
    tip: 'Only the agents that review work and report findings',
  },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
  { value: 'fable', label: 'Fable' },
];

export const AgentChips = ({
  rows,
  filter,
  onFilterChange,
}: {
  readonly rows: ReadonlyArray<AgentUsageRow>;
  readonly filter: AgentFilter;
  readonly onFilterChange: (filter: AgentFilter) => void;
}): ReactElement => (
  <Row>
    {modelChips.map((chip) => {
      const count = rows.filter((row) => passesAgentFilter(row, chip.value)).length;
      // Fable is offered only once an agent runs on it
      if (chip.value === 'fable' && count === 0 && filter !== 'fable') {
        return null;
      }
      return (
        <FilterChip
          key={chip.value}
          pressed={filter === chip.value}
          onPressedChange={(pressed) => onFilterChange(pressed ? chip.value : 'all')}
          count={count}
          className={chipClass}
          {...(chip.tip === undefined ? {} : { tip: chip.tip })}
        >
          {chip.label}
        </FilterChip>
      );
    })}
  </Row>
);

/** The chips of Chats, Tasks and Plans. */
export const LensChips = ({
  chips,
  counts,
  filter,
  onFilterChange,
}: {
  readonly chips: ReadonlyArray<ChipLabel>;
  readonly counts: Readonly<Record<string, number>>;
  readonly filter: string;
  readonly onFilterChange: (filter: string) => void;
}): ReactElement => (
  <Row>
    {chips.map((chip) => (
      <FilterChip
        key={chip.value}
        pressed={filter === chip.value}
        onPressedChange={(pressed) => onFilterChange(pressed ? chip.value : 'all')}
        count={counts[chip.value] ?? 0}
        className={chipClass}
        {...(chip.tip === undefined ? {} : { tip: chip.tip })}
      >
        {chip.label}
      </FilterChip>
    ))}
  </Row>
);
