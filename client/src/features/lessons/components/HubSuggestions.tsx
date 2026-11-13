import type { HubSuggestionStatus, HubSuggestionView } from '@shared/validation/HubSuggestion';
import type { ReactElement } from 'react';
import { useState } from 'react';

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
import type { Receipt } from './Receipt';
import { SuggestionReceipt } from './Receipt';
import type { Panel } from './SuggestionCard';
import { SuggestionCard } from './SuggestionCard';

/*
 * The Lessons page's Hub suggestions tab: what the owner's agents say the hub needs (a missing tool,
 * a badly worded tool description, a feature, a fix), read here. Filtered by status, Open by
 * default, with the counts; each suggestion is a card the owner turns into a card on a project or
 * archives with a reason (SuggestionCard.tsx). One panel is open at a time across the tab, and a
 * suggestion made or archived leaves a one-line receipt where its card was, until the owner leaves
 * the tab (docs/mockups/lessons-page-redesign.html).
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
  // the one open panel, and the receipts of what was made or archived since the tab opened
  const [open, setOpen] = useState<{ readonly id: number; readonly panel: Panel } | null>(null);
  const [receipts, setReceipts] = useState<ReadonlyMap<number, Receipt>>(new Map());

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
          description="An agent adds one when the hub lacks a tool, a tool description misled it, or the hub needs a feature or a fix. You read them here."
        />
      </div>
    );
  }
  const counts = suggestionCounts(all);
  // a made or archived suggestion is no longer open, but its receipt stands in the Open list where
  // its card was; a reopened one is a card again
  const receiptOf = (one: HubSuggestionView): Receipt | undefined =>
    status === 'open' && one.status !== 'open' ? receipts.get(one.id) : undefined;
  const shown = all.filter((one) => one.status === status || receiptOf(one) !== undefined);
  return (
    <section aria-label="Hub suggestions" className={section}>
      <div role="group" aria-label="Filter" className="flex flex-wrap items-center gap-1.5">
        {suggestionFilters.map((one) => (
          <FilterChip
            className="max-[720px]:px-3 max-[720px]:py-3"
            key={one.status}
            framed
            pressed={status === one.status}
            onPressedChange={() => {
              setOpen(null);
              onStatus(one.status);
            }}
            count={counts[one.status]}
          >
            {one.label}
          </FilterChip>
        ))}
      </div>
      {shown.length === 0 ? (
        <None>No {status} suggestions.</None>
      ) : (
        <div className="grid gap-2.5">
          {shown.map((one) => {
            const receipt = receiptOf(one);
            return receipt === undefined ? (
              <SuggestionCard
                key={one.id}
                suggestion={one}
                agents={agents}
                projects={projects}
                panel={open?.id === one.id ? open.panel : null}
                onPanel={(panel) => setOpen(panel === null ? null : { id: one.id, panel })}
                onReceipt={(made) => {
                  setOpen(null);
                  setReceipts((held) => new Map(held).set(one.id, made));
                }}
              />
            ) : (
              <SuggestionReceipt
                key={one.id}
                suggestion={one}
                receipt={receipt}
                projects={projects}
              />
            );
          })}
        </div>
      )}
    </section>
  );
};
