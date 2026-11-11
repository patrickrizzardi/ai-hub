import type { UsageLens, UsageRangeName, UsageSummary } from '@shared/validation/UsageStats';
import { usageLenses, usageRanges } from '@shared/validation/UsageStats';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { usePlanLimits } from '../../app/planLimits';
import {
  browserTimeZone,
  readFailure,
  useAgentUsage,
  useUsageReconnect,
  useUsageRows,
  useUsageSummary,
} from './api/queries';
import { LensList } from './components/LensList';
import { Loading, Note } from './components/Notes';
import { UsageHeader } from './components/UsageHeader';
import { AgentDetail, EstimatePanel } from './components/UsageSide';
import { UsageTiles } from './components/UsageTiles';
import { UsageToolbar } from './components/UsageToolbar';
import { useLensViews } from './logic/useLensViews';

/*
 * The Usage page (docs/mockups/usage.html): where the user's tokens and time go, with each one's
 * share of the weekly limit. The header and tiles sit over a list switched between four lenses; the
 * Agents lens adds the reviewers' scatter, and its rows open an agent's detail in the right-hand
 * column, which otherwise explains the estimate behind every "of week" figure. Chats, Tasks and
 * Plans expand a row in place into the agents beneath it. The lens, the range and the open agent
 * live in the address (?lens=agents&range=week&agent=12), so a link or a reload opens the same
 * view. At 700px and under the right-hand column goes, an agent's detail takes the list's place,
 * and the tables become cards.
 */

/** The width at and under which the page is laid out for a phone (the mockup's media query). */
const phoneQuery = '(max-width: 700px)';

const rangeOf = (word: string | null): UsageRangeName =>
  usageRanges.find((range) => range === word) ?? 'week';

const lensOf = (word: string | null): UsageLens =>
  usageLenses.find((lens) => lens === word) ?? 'agents';

const agentOf = (word: string | null): number | null => {
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : null;
};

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
  const phone = useMediaQuery(phoneQuery);
  const [query, setQuery] = useState('');
  const [focusSignal, setFocusSignal] = useState(0);
  const views = useLensViews();

  const summary = useUsageSummary(range, timeZone);
  const lenses = useUsageRows(range, timeZone);
  const detail = useAgentUsage(openId, range, timeZone);
  const per = summary.data?.perPercent ?? null;
  const agentRows = lenses.agents.data?.lens === 'agents' ? lenses.agents.data.rows : [];
  const openName = agentRows.find((row) => Number(row.key) === openId)?.name ?? 'Agent';

  const close = (): void => {
    setFocusSignal(0);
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
        />
        <LensList
          lens={lens}
          answer={lenses[lens]}
          per={per}
          range={range}
          timeZone={timeZone}
          query={query}
          sort={views.sort(lens)}
          onSortChange={(sort) => views.setSort(lens, sort)}
          filter={views.filter(lens)}
          onFilterChange={(filter) => views.setFilter(lens, filter)}
          phone={phone}
          openAgent={openId}
          onOpenAgent={(agentId) => {
            if (openId !== agentId) {
              setFocusSignal((count) => count + 1);
            }
            set({ agent: openId === agentId ? null : String(agentId) });
          }}
          openKeys={views.openKeys(lens)}
          onToggle={(key) => views.toggle(lens, key)}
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
            lens={lens}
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
            phone={phone}
            focusSignal={focusSignal}
          />
        )}
      </aside>
    </div>
  );
};
