import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type {
  AgentUsageRows,
  UsageLens,
  UsageRangeName,
  UsageRows,
  UsageSummary,
} from '@shared/validation/UsageStats';
import { usageLenses, usageRanges } from '@shared/validation/UsageStats';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

import { FilterChip } from '@/components/ui/FilterChip';
import { Spinner } from '@/components/ui/Spinner';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';

import { usePlanLimits } from '../../app/planLimits';
import { ApiError } from '../library/api/http';
import {
  browserTimeZone,
  useAgentUsage,
  useUsageReconnect,
  useUsageRows,
  useUsageSummary,
} from './api/queries';
import { AgentsTable } from './components/AgentsTable';
import { hasScatter, ReviewerScatter } from './components/ReviewerScatter';
import { UsageHeader } from './components/UsageHeader';
import { AgentDetail, EstimatePanel } from './components/UsageSide';
import { UsageTiles } from './components/UsageTiles';
import { UsageToolbar } from './components/UsageToolbar';
import type { AgentFilter } from './logic/agents';
import { filterAgentRows, passesAgentFilter, sortAgentRows } from './logic/agents';
import { rangeLabels } from './logic/format';

/*
 * The Usage page (docs/mockups/usage.html): where the user's tokens and time go, with each one's
 * share of the weekly limit. The header and tiles sit over a list switched between four lenses; the
 * Agents lens adds the reviewers' scatter, and its rows open an agent's detail in the right-hand
 * column, which otherwise explains the estimate behind every "of week" figure. The lens, the range
 * and the open agent live in the address (?lens=agents&range=week&agent=12), so a link or a
 * reload opens the same view.
 */

const rangeOf = (word: string | null): UsageRangeName =>
  usageRanges.find((range) => range === word) ?? 'week';

const lensOf = (word: string | null): UsageLens =>
  usageLenses.find((lens) => lens === word) ?? 'agents';

const agentOf = (word: string | null): number | null => {
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : null;
};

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

/** Why a read failed: the hub's own refusal, or that the answer could not be read. */
const readFailure = (error: Error): string =>
  error instanceof ApiError
    ? error.message
    : 'The hub’s answer could not be read. Reload the page to try again.';

const Note = ({ children }: { readonly children: string }): ReactElement => (
  <p className="m-0 px-[18px] py-10 text-center text-ui text-dim">{children}</p>
);

const Loading = ({ label }: { readonly label: string }): ReactElement => (
  <div className="grid place-items-center py-10">
    <Spinner label={label} />
  </div>
);

/** The lens, the range and the open agent, read from and written to the address. */
const useUsageAddress = (): {
  readonly range: UsageRangeName;
  readonly lens: UsageLens;
  readonly openId: number | null;
  readonly set: (changes: Record<string, string | null>) => void;
} => {
  const [params, setParams] = useSearchParams();
  const lens = lensOf(params.get('lens'));
  return {
    range: rangeOf(params.get('range')),
    lens,
    openId: lens === 'agents' ? agentOf(params.get('agent')) : null,
    set: (changes) => {
      setParams(
        (held) => {
          const next = new URLSearchParams(held);
          for (const [key, value] of Object.entries(changes)) {
            if (value === null) {
              next.delete(key);
            } else {
              next.set(key, value);
            }
          }
          return next;
        },
        { replace: true },
      );
    },
  };
};

const AgentChips = ({
  rows,
  filter,
  onFilterChange,
}: {
  readonly rows: AgentUsageRows['rows'];
  readonly filter: AgentFilter;
  readonly onFilterChange: (filter: AgentFilter) => void;
}): ReactElement => (
  <div role="group" aria-label="Filter" className="flex flex-wrap gap-0.5 px-[18px] pb-2.5">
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
          {...(chip.tip === undefined ? {} : { tip: chip.tip })}
        >
          {chip.label}
        </FilterChip>
      );
    })}
  </div>
);

interface ListProps {
  readonly lens: UsageLens;
  readonly answer: UseQueryResult<UsageRows>;
  readonly per: TokensPerPercent | null;
  readonly range: UsageRangeName;
  readonly timeZone: string;
  readonly query: string;
  readonly filter: AgentFilter;
  readonly openId: number | null;
  readonly onOpen: (agentId: number) => void;
}

/** The list under the toolbar: the Agents lens's scatter and table. */
const LensList = ({
  lens,
  answer,
  per,
  range,
  timeZone,
  query,
  filter,
  openId,
  onOpen,
}: ListProps): ReactElement => {
  const [sort, setSort] = useState<SortState>({ key: 'tokens', direction: 'desc' });
  if (lens !== 'agents') {
    return <Note>{`The ${lens} lens arrives in the next change.`}</Note>;
  }
  if (answer.error !== null) {
    return <Note>{readFailure(answer.error)}</Note>;
  }
  if (answer.data?.lens !== 'agents') {
    return <Loading label="Loading agents" />;
  }
  const all = answer.data;
  const rows = sortAgentRows(filterAgentRows(all.rows, filter, query), sort);
  return (
    <>
      {hasScatter(rows) ? (
        <ReviewerScatter
          rows={rows}
          rangeLabel={rangeLabels[range]}
          openId={openId}
          onOpen={onOpen}
        />
      ) : null}
      <AgentsTable
        rows={rows}
        total={all.rows.length}
        buckets={all.buckets}
        per={per}
        timeZone={timeZone}
        sort={sort}
        onSortChange={setSort}
        openId={openId}
        onOpen={onOpen}
      />
    </>
  );
};

const SummaryArea = ({
  summary,
  timeZone,
  now,
}: {
  readonly summary: UseQueryResult<UsageSummary>;
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  const live = usePlanLimits().data?.limits ?? null;
  if (summary.data === undefined) {
    return summary.error === null ? (
      <Loading label="Loading usage" />
    ) : (
      <Note>{readFailure(summary.error)}</Note>
    );
  }
  return (
    <>
      <UsageHeader
        summary={summary.data}
        live={{ fiveHour: live?.fiveHour ?? null, sevenDay: live?.sevenDay ?? null }}
        timeZone={timeZone}
        now={now}
      />
      <UsageTiles summary={summary.data} timeZone={timeZone} />
    </>
  );
};

/** Escape closes the open agent wherever focus is. */
const useEscape = (active: boolean, onEscape: () => void): void => {
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onEscape();
      }
    };
    document.addEventListener('keydown', onKey);
    return (): void => {
      document.removeEventListener('keydown', onKey);
    };
  });
};

export const UsagePage = (): ReactElement => {
  useUsageReconnect();
  const { range, lens, openId, set } = useUsageAddress();
  const [timeZone] = useState(browserTimeZone);
  const now = useNow();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AgentFilter>('all');

  const summary = useUsageSummary(range, timeZone);
  const lenses = useUsageRows(range, timeZone);
  const detail = useAgentUsage(openId, range, timeZone);
  const per = summary.data?.perPercent ?? null;
  const agentRows = lenses.agents.data?.lens === 'agents' ? lenses.agents.data.rows : [];
  const openName = agentRows.find((row) => Number(row.key) === openId)?.name ?? 'Agent';

  const close = (): void => {
    set({ agent: null });
    // focus goes back to the row the detail came from
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-agent-row="${openId ?? ''}"]`)?.focus();
    });
  };
  useEscape(openId !== null, close);

  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)_380px] gap-px bg-line-solid max-[700px]:grid-cols-[minmax(0,1fr)]">
      <div
        className={cx(
          'min-h-0 min-w-0 overflow-auto bg-region',
          openId !== null && 'max-[700px]:hidden',
        )}
      >
        <SummaryArea summary={summary} timeZone={timeZone} now={now} />
        <UsageToolbar
          lens={lens}
          onLensChange={(next) => {
            setQuery('');
            set({ lens: next === 'agents' ? null : next, agent: null });
          }}
          counts={{
            agents: lenses.agents.data?.rows.length,
            chats: lenses.chats.data?.rows.length,
            tasks: lenses.tasks.data?.rows.length,
            plans: lenses.plans.data?.rows.length,
          }}
          range={range}
          onRangeChange={(next) => set({ range: next === 'week' ? null : next })}
          query={query}
          onQueryChange={setQuery}
          chips={
            lens === 'agents' ? (
              <AgentChips rows={agentRows} filter={filter} onFilterChange={setFilter} />
            ) : null
          }
        />
        <LensList
          lens={lens}
          answer={lenses[lens]}
          per={per}
          range={range}
          timeZone={timeZone}
          query={query}
          filter={filter}
          openId={openId}
          onOpen={(agentId) => set({ agent: openId === agentId ? null : String(agentId) })}
        />
      </div>
      <aside
        aria-label={
          openId === null ? 'How the share of the week is worked out' : `${openName} details`
        }
        className={cx('min-h-0 overflow-auto bg-rail', openId === null && 'max-[700px]:hidden')}
      >
        {openId === null ? (
          <EstimatePanel
            per={per}
            reports={summary.data?.reports ?? []}
            timeZone={timeZone}
            now={now}
          />
        ) : (
          <AgentDetail
            detail={detail.data}
            name={openName}
            failed={detail.error === null ? null : readFailure(detail.error)}
            per={per}
            range={range}
            timeZone={timeZone}
            now={now}
            onClose={close}
          />
        )}
      </aside>
    </div>
  );
};
