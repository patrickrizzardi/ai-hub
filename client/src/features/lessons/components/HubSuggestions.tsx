import type { HubSuggestionStatus, HubSuggestionView } from '@shared/validation/HubSuggestion';
import type { ReactElement } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Spinner } from '@/components/ui/Spinner';
import { describeFailure } from '@/lib/failure';

import { useAgents, useProjects } from '../../library/api/queries';
import { useSuggestions } from '../api/suggestionQueries';
import { suggestionCounts, suggestionFilters } from '../logic/suggestions';
import { None } from './Atoms';
import { SuggestionCard } from './SuggestionCard';

/*
 * The Lessons page's Hub suggestions tab: what the owner's agents say the hub needs (a missing tool,
 * a badly worded tool description, a feature, a fix), filed with suggest_hub_change and read here.
 * Filtered by status, Open by default, with the counts; each suggestion is a card the owner turns
 * into a card on a project or archives with a reason (SuggestionCard.tsx).
 */

interface HubSuggestionsProps {
  readonly status: HubSuggestionStatus;
  readonly onStatus: (status: HubSuggestionStatus) => void;
}

const section =
  'grid min-h-0 flex-1 content-start gap-4 overflow-auto bg-bg px-6 pt-[18px] pb-12 max-[720px]:px-3.5 max-[720px]:pt-3.5 max-[720px]:pb-10';

export const HubSuggestions = ({ status, onStatus }: HubSuggestionsProps): ReactElement => {
  const query = useSuggestions();
  const agents = useAgents().data;
  const projects = useProjects().data;

  if (query.error !== null) {
    return (
      <div className="p-6">
        <InlineNotice tone="warn">{describeFailure(query.error).message}</InlineNotice>
      </div>
    );
  }
  if (query.data === undefined) {
    return (
      <div className="grid flex-1 place-items-center">
        <Spinner label="Reading the hub suggestions" />
      </div>
    );
  }
  const all: ReadonlyArray<HubSuggestionView> = query.data;
  if (all.length === 0) {
    return (
      <div className="grid flex-1 place-items-center bg-bg">
        <EmptyState
          icon={<Icon name="lessons" size={17} strokeWidth={1.8} />}
          title="No hub suggestions yet"
          description="Agents file them with suggest_hub_change when the hub lacks a tool, a tool description misled them, or the hub needs a feature or a fix. They show here for you to read."
        />
      </div>
    );
  }
  const counts = suggestionCounts(all);
  const shown = all.filter((one) => one.status === status);
  return (
    <section aria-label="Hub suggestions" className={section}>
      <div role="group" aria-label="Status" className="flex flex-wrap items-center gap-1.5">
        {suggestionFilters.map((one) => (
          <FilterChip
            key={one.status}
            framed
            pressed={status === one.status}
            onPressedChange={() => onStatus(one.status)}
            count={counts[one.status]}
          >
            {one.label}
          </FilterChip>
        ))}
      </div>
      <p className="m-0 text-label text-dim">
        What your agents say the hub needs. Make a card from one to plan the work, or archive it
        with a reason.
      </p>
      {shown.length === 0 ? (
        <None>No {status} suggestions.</None>
      ) : (
        <div className="grid gap-2.5">
          {shown.map((one) => (
            <SuggestionCard key={one.id} suggestion={one} agents={agents} projects={projects} />
          ))}
        </div>
      )}
    </section>
  );
};
