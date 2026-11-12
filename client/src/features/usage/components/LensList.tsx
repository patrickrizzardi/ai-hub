import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type {
  ChatUsageRow,
  PlanUsageRow,
  TaskUsageRow,
  UsageLens,
  UsageRows,
  UsageTotals,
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

/*
 * Everything under the toolbar: the filter chips and the lens's list. Agents draw the reviewers'
 * scatter and their table; Chats, Tasks and Plans draw a table with an "outside" row last; at 700px
 * and under every lens draws cards with a Sort row instead.
 */

export interface LensListProps {
  readonly lens: UsageLens;
  readonly answer: UseQueryResult<UsageRows>;
  readonly per: TokensPerPercent | null;
  /** The account, range and zone the list is read for. */
  readonly scope: UsageScope;
  /** The account's name, for the line shown when it ran nothing in the range. */
  readonly accountName: string | null;
  readonly query: string;
  readonly sort: SortState;
  readonly onSortChange: (sort: SortState) => void;
  readonly filter: string;
  readonly onFilterChange: (filter: string) => void;
  /** The columns the Columns menu turned on or off for this lens's table (and its cards). */
  readonly choice: ColumnChoice;
  readonly phone: boolean;
  /** The open agent (Agents lens). */
  readonly openAgent: number | null;
  readonly onOpenAgent: (agentId: number) => void;
  /** The expanded rows (Chats, Tasks and Plans). */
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
  /** What goes between the chips and the table, given the rows it shows: the Plans' colour key. */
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
  const { per, scope, sort, onSortChange, filter, phone, choice } = shared;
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
            shown.outside === null ? null : outsideCard(outsideRow.label, shown.outside, per)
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
            per={per}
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
  const { per, scope, sort, onSortChange, phone, openAgent, onOpenAgent, choice } = shared;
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
          entries={shown.map((row) => ({ card: agentCard(row, per, choice), expand: null }))}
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
          columns={agentTableColumns(per, buckets, scope.tz)}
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
  // an account that ran nothing in the range has nothing to list or filter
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
        columns={chatTableColumns(shared.per)}
        card={(row) => chatCard(row, shared.per, shared.choice)}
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
        columns={taskTableColumns(shared.per)}
        card={(row) => taskCard(row, shared.per, shared.choice)}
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
      columns={planTableColumns(shared.per, colours)}
      card={(row) => planCard(row, shared.per, shared.choice)}
      expandable={(row) => ({ lens: 'plans', row })}
      rows={rows}
      outside={outside}
      beforeTable={(shown) => <ShareLegend entries={legendEntries(shown, colours)} />}
      shared={shared}
    />
  );
};
