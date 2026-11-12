import type { NoteShare, NoteTrigger } from '@shared/validation/Note';
import type { ReactElement } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';
import { SearchBox } from '@/components/ui/SearchBox';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { SegmentedControl } from '@/components/ui/SegmentedControl';

import type { Agent, Project } from '../../library/api/types';
import type { AgentMode, NoteFilters, ProjectFilter, StatusFilter } from '../logic/notes';

const EVERY = 'every';

const projectValue = (project: ProjectFilter): string => {
  if (project === 'every') {
    return EVERY;
  }
  return project === 'global' ? 'global' : String(project);
};

const projectOf = (value: string): ProjectFilter => {
  if (value === EVERY || value === 'global') {
    return value;
  }
  return Number(value);
};

const toggled = <Item,>(items: ReadonlyArray<Item>, item: Item, on: boolean): Array<Item> =>
  on ? [...items, item] : items.filter((one) => one !== item);

interface NotesFiltersProps {
  readonly filters: NoteFilters;
  readonly onChange: (next: NoteFilters) => void;
  readonly agents: ReadonlyArray<Agent>;
  readonly projects: ReadonlyArray<Project>;
  readonly counts: { readonly active: number; readonly look: number; readonly archived: number };
}

const scopeChips: ReadonlyArray<{ readonly value: NoteShare; readonly label: string }> = [
  { value: 'none', label: 'Private' },
  { value: 'role', label: 'Role' },
  { value: 'all', label: 'Every agent' },
];

const triggerChips: ReadonlyArray<{ readonly value: NoteTrigger; readonly label: string }> = [
  { value: 'ALWAYS', label: 'Always' },
  { value: 'RELEVANCE', label: 'Relevance' },
];

/** The search, the agent and project pickers, and the status, sharing and trigger chips. */
export const NotesFilters = ({
  filters,
  onChange,
  agents,
  projects,
  counts,
}: NotesFiltersProps): ReactElement => {
  const agentOptions: Array<SelectOption> = [
    { value: EVERY, label: 'Every agent' },
    ...agents.map((agent) => ({ value: String(agent.id), label: agent.name })),
  ];
  const projectOptions: Array<SelectOption> = [
    { value: EVERY, label: 'Every project' },
    { value: 'global', label: 'Global only' },
    ...projects.map((project) => ({ value: String(project.id), label: project.name })),
  ];
  const setStatus = (status: StatusFilter, pressed: boolean): void =>
    onChange({ ...filters, status: pressed ? status : 'active' });
  return (
    <div className="grid gap-2 px-[18px] pt-3 pb-2.5 @max-[901px]/list:px-3.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <SearchBox
          aria-label="Search notes"
          placeholder="Search titles, Read when lines, owners"
          value={filters.query}
          onValueChange={(query) => onChange({ ...filters, query })}
          className="max-w-80 flex-[1_1_220px] max-[640px]:max-w-none max-[640px]:basis-full"
        />
        <span className="inline-flex items-center gap-1.5">
          <Select
            aria-label="Agent"
            className="w-auto min-w-40"
            options={agentOptions}
            value={filters.agentId === null ? EVERY : String(filters.agentId)}
            onValueChange={(value) =>
              onChange({ ...filters, agentId: value === EVERY ? null : Number(value) })
            }
          />
          {filters.agentId === null ? null : (
            <SegmentedControl<AgentMode>
              aria-label="Agent filter means"
              segments={[
                { value: 'owns', label: 'owns', tip: 'Notes this agent owns' },
                {
                  value: 'receives',
                  label: 'receives',
                  tip: 'Every note that reaches this agent: its own, its roles’ and every agent’s',
                },
              ]}
              value={filters.agentMode}
              onValueChange={(agentMode) => onChange({ ...filters, agentMode })}
            />
          )}
        </span>
        <span className="inline-flex">
          <Select
            aria-label="Project"
            className="w-auto min-w-40"
            options={projectOptions}
            value={projectValue(filters.project)}
            onValueChange={(value) => onChange({ ...filters, project: projectOf(value) })}
          />
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span role="group" aria-label="Status" className="inline-flex flex-wrap gap-1.5">
          <FilterChip
            framed
            pressed={filters.status === 'active'}
            count={counts.active}
            onPressedChange={(pressed) => setStatus('active', pressed)}
          >
            Active
          </FilterChip>
          <FilterChip
            framed
            pressed={filters.status === 'look'}
            count={counts.look}
            className="[&_em]:text-warn"
            onPressedChange={(pressed) => setStatus('look', pressed)}
          >
            Needs a look
          </FilterChip>
          <FilterChip
            framed
            pressed={filters.status === 'archived'}
            count={counts.archived}
            onPressedChange={(pressed) => setStatus('archived', pressed)}
          >
            Archived
          </FilterChip>
        </span>
        <span role="group" aria-label="Shared with" className="inline-flex flex-wrap gap-1.5">
          {scopeChips.map((chip) => (
            <FilterChip
              key={chip.value}
              framed
              pressed={filters.scopes.includes(chip.value)}
              onPressedChange={(on) =>
                onChange({ ...filters, scopes: toggled(filters.scopes, chip.value, on) })
              }
            >
              {chip.label}
            </FilterChip>
          ))}
        </span>
        <span role="group" aria-label="Trigger" className="inline-flex flex-wrap gap-1.5">
          {triggerChips.map((chip) => (
            <FilterChip
              key={chip.value}
              framed
              pressed={filters.triggers.includes(chip.value)}
              onPressedChange={(on) =>
                onChange({ ...filters, triggers: toggled(filters.triggers, chip.value, on) })
              }
            >
              {chip.label}
            </FilterChip>
          ))}
        </span>
      </div>
    </div>
  );
};
