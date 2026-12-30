import type {
  ChatUsageRow,
  PlanUsageRow,
  TaskUsageRow,
  UsageLens,
  UsageRows,
  UsageTotals,
  WeekReport,
} from '@shared/validation/UsageStats';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import type { SortState } from '@/lib/sort';

import type { UsageScope } from '../api/queries';
import { readFailure } from '../api/queries';
import type { ExpandableRow } from '../api/useExpansion';
import { nothingRan } from '../logic/account';
import type { AgentFilter } from '../logic/agents';
import { agentFilterOf, filterAgentRows, sortAgentRows } from '../logic/agents';
import type { CardModel } from '../logic/cards';
import {
  agentCard,
  chatCard,
  outsideCard,
  planCard,
  sortOptionsFor,
  taskCard,
} from '../logic/cards';
import { rangeLabels } from '../logic/format';
import type { LensSpec, LensView } from '../logic/lenses';
import {
  assembleLens,
  chatSpec,
  outsideRows,
  planSpec,
  sortKindOf,
  taskSpec,
} from '../logic/lenses';
import { agentColours, legendEntries } from '../logic/shares';
import type { ColumnChoice } from '../logic/tableColumns';
import { agentTableColumns } from './agentColumns';
import { AgentsTable } from './AgentsTable';
import { AgentChips, LensChips } from './FilterChips';
import { LensCards } from './LensCards';
import type { TableColumn, TableRow } from './LensTable';
import { LensTable } from './LensTable';
import { LiveRegion, Note, ReadStatus } from './Notes';
import { ShareLegend } from './PlanShare';
import { hasScatter, ReviewerScatter } from './ReviewerScatter';
import { chatTableColumns, planTableColumns, taskTableColumns } from './lensColumns';

export interface LensListProps {
  readonly lens: UsageLens;
  readonly answer: UseQueryResult<UsageRows>;
  readonly week: WeekReport | null;
  readonly scope: UsageScope;
  readonly accountName: string | null;
  readonly query: string;
  readonly sort: SortState;
  readonly onSortChange: (sort: SortState) => void;
  readonly filter: string;
  readonly onFilterChange: (filter: string) => void;
  readonly choice: ColumnChoice;
  readonly phone: boolean;
  readonly openAgent: number | null;
  readonly onOpenAgent: (agentId: number) => void;
  readonly openKeys: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
}

interface RowsLensProps<Row extends TableRow & UsageTotals, Column extends string> {
  readonly lens: 'chats' | 'tasks' | 'plans';
  readonly spec: LensSpec<Row, Column>;
  readonly columns: ReadonlyArray<TableColumn<Row>>;
  readonly card: (row: Row) => CardModel;
  readonly expandable: (row: Row) => ExpandableRow;
  readonly rows: ReadonlyArray<Row>;
  readonly outside: UsageTotals;
  readonly beforeTable?: (shown: ReadonlyArray<Row>) => ReactElement | null;
  readonly shared: LensListProps;
}

const noneWord = { chats: 'chat', tasks: 'task', plans: 'plan' } as const;
const lensLabels = { agents: 'Agents', chats: 'Chats', tasks: 'Tasks', plans: 'Plans' } as const;

const RowsLens = <Row extends TableRow & UsageTotals, Column extends string>({
  lens,
  spec,
  columns,
  card,
  expandable,
  rows,
  outside,
  beforeTable,
  shared,
}: RowsLensProps<Row, Column>): ReactElement => {
  const { week, scope, sort, onSortChange, filter, phone, choice } = shared;
  const view: LensView = { sort, filter, query: shared.query };
  const shown = assembleLens(spec, rows, outside, view);
  const emptyText =
    rows.length === 0
      ? `No ${noneWord[lens]} ran in this range.`
      : 'Nothing matches. Clear the search or pick another filter.';
  const outsideRow = outsideRows[lens];
  return (
    <>
      <LensChips
        chips={spec.chips}
        counts={shown.counts}
        filter={filter}
        onFilterChange={shared.onFilterChange}
      />
      {phone ? (
        <LensCards
          label={lensLabels[lens]}
          sortOptions={sortOptionsFor(lens, choice)}
          sort={sort}
          onSortChange={onSortChange}
          entries={shown.rows.map((row) => ({ card: card(row), expand: expandable(row) }))}
          emptyText={emptyText}
          outside={
            shown.outside === null ? null : outsideCard(outsideRow.label, shown.outside, week)
          }
          openKeys={shared.openKeys}
          onActivate={shared.onToggle}
          scope={scope}
        />
      ) : (
        <>
          {beforeTable?.(shown.rows)}
          <LensTable
            label={lensLabels[lens]}
            columns={columns}
            choice={choice}
            kindOf={(key) => sortKindOf(spec, key)}
            rows={shown.rows}
            emptyText={emptyText}
            outside={shown.outside}
            outsideRow={outsideRow}
            week={week}
            sort={sort}
            onSortChange={onSortChange}
            openKeys={shared.openKeys}
            onToggle={shared.onToggle}
            expandable={expandable}
            scope={scope}
          />
        </>
      )}
    </>
  );
};

const AgentsLens = ({
  shared,
  rows,
  buckets,
}: {
  readonly shared: LensListProps;
  readonly rows: Extract<UsageRows, { lens: 'agents' }>['rows'];
  readonly buckets: Extract<UsageRows, { lens: 'agents' }>['buckets'];
}): ReactElement => {
  const { week, scope, sort, onSortChange, phone, openAgent, onOpenAgent, choice } = shared;
  const filter: AgentFilter = agentFilterOf(shared.filter);
  const shown = sortAgentRows(filterAgentRows(rows, filter, shared.query), sort);
  return (
    <>
      <AgentChips rows={rows} filter={filter} onFilterChange={shared.onFilterChange} />
      {hasScatter(shown) ? (
        <ReviewerScatter
          rows={shown}
          rangeLabel={rangeLabels[scope.range]}
          openId={openAgent}
          onOpen={onOpenAgent}
        />
      ) : null}
      {phone ? (
        <LensCards
          label={lensLabels.agents}
          sortOptions={sortOptionsFor('agents', choice)}
          sort={sort}
          onSortChange={onSortChange}
          entries={shown.map((row) => ({ card: agentCard(row, week, choice), expand: null }))}
          emptyText={
            rows.length === 0
              ? 'No agent ran in this range.'
              : 'Nothing matches. Clear the search or pick another filter.'
          }
          outside={null}
          openKeys={new Set()}
          onActivate={(key) => onOpenAgent(Number(key))}
          scope={scope}
        />
      ) : (
        <AgentsTable
          columns={agentTableColumns(week, buckets, scope.tz)}
          choice={choice}
          rows={shown}
          total={rows.length}
          sort={sort}
          onSortChange={onSortChange}
          openId={openAgent}
          onOpen={onOpenAgent}
        />
      )}
    </>
  );
};

export const LensList = (shared: LensListProps): ReactElement => {
  const { lens, answer } = shared;
  const { data } = answer;
  if (answer.error !== null || data === undefined || data.lens !== lens) {
    return (
      <ReadStatus
        loading={`Loading ${lens}`}
        failure={answer.error === null ? null : readFailure(answer.error)}
      />
    );
  }
  if (data.total.runs === 0) {
    return (
      <LiveRegion role="status">
        <Note>{nothingRan(shared.accountName, shared.scope.range)}</Note>
      </LiveRegion>
    );
  }
  if (data.lens === 'agents') {
    return <AgentsLens shared={shared} rows={data.rows} buckets={data.buckets} />;
  }
  if (data.lens === 'chats') {
    return (
      <RowsLens<ChatUsageRow, (typeof chatSpec.columns)[number]>
        lens="chats"
        spec={chatSpec}
        columns={chatTableColumns(shared.week)}
        card={(row) => chatCard(row, shared.week, shared.choice)}
        expandable={(row) => ({ lens: 'chats', row })}
        rows={data.rows}
        outside={data.outside}
        shared={shared}
      />
    );
  }
  if (data.lens === 'tasks') {
    return (
      <RowsLens<TaskUsageRow, (typeof taskSpec.columns)[number]>
        lens="tasks"
        spec={taskSpec}
        columns={taskTableColumns(shared.week)}
        card={(row) => taskCard(row, shared.week, shared.choice)}
        expandable={(row) => ({ lens: 'tasks', row })}
        rows={data.rows}
        outside={data.outside}
        shared={shared}
      />
    );
  }
  return <PlansLens shared={shared} rows={data.rows} outside={data.outside} />;
};

const PlansLens = ({
  shared,
  rows,
  outside,
}: {
  readonly shared: LensListProps;
  readonly rows: ReadonlyArray<PlanUsageRow>;
  readonly outside: UsageTotals;
}): ReactElement => {
  const colours = agentColours(
    rows.flatMap((row) => row.byAgent.flatMap((part) => (part.name === null ? [] : [part.name]))),
  );
  return (
    <RowsLens<PlanUsageRow, (typeof planSpec.columns)[number]>
      lens="plans"
      spec={planSpec}
      columns={planTableColumns(shared.week, colours)}
      card={(row) => planCard(row, shared.week, shared.choice)}
      expandable={(row) => ({ lens: 'plans', row })}
      rows={rows}
      outside={outside}
      beforeTable={(shown) => <ShareLegend entries={legendEntries(shown, colours)} />}
      shared={shared}
    />
  );
};
