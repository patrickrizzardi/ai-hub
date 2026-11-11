import type { PlanWindow } from '@shared/validation/PlanLimits';
import type {
  UsageAccount,
  UsageLens,
  UsageRangeName,
  UsageSummary,
} from '@shared/validation/UsageStats';
import { usageLenses, usageRanges } from '@shared/validation/UsageStats';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';

import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { usePlanLimits } from '../../app/planLimits';
import type { UsageScope } from './api/queries';
import {
  browserTimeZone,
  readFailure,
  useAgentUsage,
  useUsageAccounts,
  useUsageReconnect,
  useUsageRows,
  useUsageSummary,
} from './api/queries';
import { LensList } from './components/LensList';
import { Loading, Note } from './components/Notes';
import { AccountLine, UsageHeader } from './components/UsageHeader';
import { AgentDetail, EstimatePanel } from './components/UsageSide';
import { UsageTiles } from './components/UsageTiles';
import { UsageToolbar } from './components/UsageToolbar';
import { accountParamOf, chooseAccount } from './logic/account';
import { useLensViews } from './logic/useLensViews';

/*
 * The Usage page (docs/mockups/usage.html): where the user's tokens and time go on one Claude
 * account at a time, with each one's share of that account's weekly limit. The account line, the
 * header and the tiles sit over a list switched between four lenses; the Agents lens adds the
 * reviewers' scatter, and its rows open an agent's detail in the right-hand column, which otherwise
 * explains the estimate behind every "of week" figure. Chats, Tasks and Plans expand a row in place
 * into the agents beneath it. The page opens on the default account; the account (when it is not
 * the default), the lens, the range and the open agent live in the address
 * (?account=3&lens=agents&range=week&agent=12), so a link or a reload opens the same view. Another
 * account reads everything again, closes the open agent and every expanded row. At 700px and under
 * the right-hand column goes, an agent's detail takes the list's place, and the tables become cards.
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

/** The account, the lens, the range and the open agent, read from and written to the address. */
const useUsageAddress = (): {
  readonly accountId: number | null;
  readonly range: UsageRangeName;
  readonly lens: UsageLens;
  readonly openId: number | null;
  readonly set: (changes: Record<string, string | null>) => void;
} => {
  const [params, setParams] = useSearchParams();
  const lens = lensOf(params.get('lens'));
  return {
    accountId: accountParamOf(params.get('account')),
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
  account,
  live,
  timeZone,
  now,
}: {
  readonly summary: UseQueryResult<UsageSummary>;
  readonly account: UsageAccount | null;
  /** The account's own live plan-limit windows, null until a run on it reported them. */
  readonly live: { readonly fiveHour: PlanWindow | null; readonly sevenDay: PlanWindow | null };
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => (
  <>
    {account === null ? null : <AccountLine account={account} timeZone={timeZone} />}
    <SummaryFigures summary={summary} live={live} timeZone={timeZone} now={now} />
  </>
);

const SummaryFigures = ({
  summary,
  live,
  timeZone,
  now,
}: {
  readonly summary: UseQueryResult<UsageSummary>;
  readonly live: { readonly fiveHour: PlanWindow | null; readonly sevenDay: PlanWindow | null };
  readonly timeZone: string;
  readonly now: number;
}): ReactElement => {
  if (summary.data === undefined) {
    return summary.error === null ? (
      <Loading label="Loading usage" />
    ) : (
      <Note>{readFailure(summary.error)}</Note>
    );
  }
  return (
    <>
      <UsageHeader summary={summary.data} live={live} timeZone={timeZone} now={now} />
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

interface AccountInView {
  /** Why the accounts could not be read, null while they read or once they have. */
  readonly failed: string | null;
  readonly accounts: ReadonlyArray<UsageAccount>;
  readonly account: UsageAccount | null;
  readonly scope: UsageScope;
  /** The account's own live plan-limit windows (the plan-limits source carries each account's). */
  readonly live: { readonly fiveHour: PlanWindow | null; readonly sevenDay: PlanWindow | null };
}

/** The account the page shows (the one the address wants, else the default) and what it reads. */
const useAccountInView = (
  wanted: number | null,
  range: UsageRangeName,
  timeZone: string,
): AccountInView => {
  const answer = useUsageAccounts();
  const limits = usePlanLimits().data?.accounts;
  const accounts = answer.data?.accounts ?? [];
  const account = chooseAccount(accounts, wanted);
  const accountId = account === null ? null : account.id;
  const own = limits?.find((one) => one.id === accountId)?.limits ?? null;
  return {
    failed: answer.error === null ? null : readFailure(answer.error),
    accounts,
    account,
    scope: { accountId, range, tz: timeZone, ready: answer.data !== undefined },
    live: { fiveHour: own?.fiveHour ?? null, sevenDay: own?.sevenDay ?? null },
  };
};

export const UsagePage = (): ReactElement => {
  useUsageReconnect();
  const { accountId: wanted, range, lens, openId, set } = useUsageAddress();
  const [timeZone] = useState(browserTimeZone);
  const now = useNow();
  const phone = useMediaQuery(phoneQuery);
  const [query, setQuery] = useState('');
  const [focusSignal, setFocusSignal] = useState(0);
  const views = useLensViews();

  const { failed, accounts, account, scope, live } = useAccountInView(wanted, range, timeZone);
  const accountName = account === null ? null : account.name;
  const summary = useUsageSummary(scope);
  const lenses = useUsageRows(scope);
  const detail = useAgentUsage(openId, scope);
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
        {failed === null ? (
          <SummaryArea
            summary={summary}
            account={account}
            live={live}
            timeZone={timeZone}
            now={now}
          />
        ) : (
          <Note>{failed}</Note>
        )}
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
          accounts={accounts}
          accountId={scope.accountId}
          onAccountChange={(next) => {
            views.closeAll();
            const isDefault = accounts.some((one) => one.id === next && one.isDefault);
            set({ account: isDefault ? null : String(next), agent: null });
          }}
          query={query}
          onQueryChange={setQuery}
        />
        <LensList
          lens={lens}
          answer={lenses[lens]}
          per={per}
          scope={scope}
          accountName={accountName}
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
            accountName={accountName}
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
