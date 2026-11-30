import type { ReactElement } from 'react';
import { useState } from 'react';

import { readFailure, useAgentUsage, useUsageRows, useUsageSummary } from '../api/queries';
import type { LensViews } from '../logic/useLensViews';
import { useEscape } from '../logic/useEscape';
import { ColumnsControl } from './ColumnsControl';
import { LensList } from './LensList';
import { ReadStatus } from './Notes';
import type { ViewProps } from './pageParts';
import { SummaryFigures } from './pageParts';
import { spendMenuColumns } from './spendColumns';
import { AsideSlot } from './UsageFrame';
import { AgentDetail, EstimatePanel } from './UsageSide';
import { UsageToolbar } from './UsageToolbar';

/*
 * The Spend tab (docs/mockups/usage.html): where the user's tokens and time go on one Claude account
 * at a time, with each one's share of that account's weekly limit. The header and the tiles sit over
 * a list switched between four lenses; the Agents lens adds the reviewers' scatter, and its rows
 * open an agent's detail in the right-hand column, which otherwise explains the estimate behind every
 * "of week" figure. Chats, Tasks and Plans expand a row in place into the agents beneath it. The lens,
 * and the open agent live in the address (?lens=agents&agent=12), beside the tab, account and range
 * (UsagePage.tsx). Another account closes the open agent and every expanded row. At 700px and under
 * the right-hand column goes, an agent's detail takes the list's place, and the tables become cards.
 */

export const SpendView = ({
  address,
  place,
  timeZone,
  now,
  phone,
  tables,
  views,
  onAccountChange,
}: ViewProps & { readonly views: LensViews }): ReactElement => {
  const { range, lens, openId, set } = address;
  const { failed, accounts, account, scope, live } = place;
  const [query, setQuery] = useState('');
  const [focusSignal, setFocusSignal] = useState(0);

  const accountName = account === null ? null : account.name;
  const summary = useUsageSummary(scope);
  const lenses = useUsageRows(scope);
  const detail = useAgentUsage(openId, scope);
  const week = summary.data?.week?.report ?? null;
  const agentRows = lenses.agents.data?.lens === 'agents' ? lenses.agents.data.rows : [];
  const openName = agentRows.find((row) => Number(row.key) === openId)?.name ?? 'Agent';
  const tableId = `spend-${lens}`;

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
    <>
      {failed === null ? (
        <SummaryFigures summary={summary} live={live} timeZone={timeZone} now={now} />
      ) : (
        <ReadStatus loading={null} failure={failed} />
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
        onAccountChange={onAccountChange}
        query={query}
        onQueryChange={setQuery}
        columns={
          <ColumnsControl
            columns={spendMenuColumns(lens)}
            choice={tables.choice(tableId)}
            onChange={(choice) => tables.setChoice(tableId, choice)}
          />
        }
      />
      {failed === null ? (
        <LensList
          lens={lens}
          answer={lenses[lens]}
          week={week}
          scope={scope}
          accountName={accountName}
          query={query}
          sort={views.sort(lens)}
          onSortChange={(sort) => views.setSort(lens, sort)}
          filter={views.filter(lens)}
          onFilterChange={(filter) => views.setFilter(lens, filter)}
          choice={tables.choice(tableId)}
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
      ) : null}
      <AsideSlot
        label={openId === null ? 'How the share of the week is worked out' : `${openName} details`}
        detailOpen={openId !== null}
      >
        {openId === null ? (
          <EstimatePanel
            lens={lens}
            accountName={accountName}
            week={week}
            reports={summary.data?.reports ?? []}
            timeZone={timeZone}
            now={now}
          />
        ) : (
          <AgentDetail
            detail={detail.data}
            name={openName}
            failed={detail.error === null ? null : readFailure(detail.error)}
            week={week}
            range={range}
            timeZone={timeZone}
            now={now}
            onClose={close}
            phone={phone}
            focusSignal={focusSignal}
          />
        )}
      </AsideSlot>
    </>
  );
};
