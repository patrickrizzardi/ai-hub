import type { AgentUsageRow } from '@shared/validation/UsageStats';
import type { KeyboardEvent, ReactElement } from 'react';

import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';

import { agentColumnKind } from '../logic/agents';
import type { ColumnChoice } from '../logic/tableColumns';
import { visibleColumns } from '../logic/tableColumns';
import type { AgentTableColumn } from './agentColumns';
import { EmptyAnnouncement } from './Notes';
import { cellSpacing, groupCell, groupEdge, groupHead, headCell } from './tableStyles';

/*
 * The Agents lens's table (docs/mockups/usage.html, `table.t` with the agents' columns): one row per
 * agent that ran in the range, a "Reviewers and verifiers" column group on the right, and a click,
 * Enter or Space on a row opening its detail. The columns drawn are the ones the Columns menu
 * leaves on (the name always); the group's heading goes when none of its columns is.
 */

interface AgentsTableProps {
  /** Every column the table can draw (agentColumns.tsx), in order. */
  readonly columns: ReadonlyArray<AgentTableColumn>;
  readonly choice: ColumnChoice;
  readonly rows: ReadonlyArray<AgentUsageRow>;
  /** How many rows the range has before the search and chips: says why the list is empty. */
  readonly total: number;
  readonly sort: SortState;
  readonly onSortChange: (sort: SortState) => void;
  readonly openId: number | null;
  readonly onOpen: (agentId: number) => void;
}

export const AgentsTable = ({
  columns: all,
  choice,
  rows,
  total,
  sort,
  onSortChange,
  openId,
  onOpen,
}: AgentsTableProps): ReactElement => {
  const columns = visibleColumns(all, choice);
  const plain = columns.filter((column) => !column.reviewer).length;
  const firstReviewer = columns.findIndex((column) => column.reviewer);
  const edge = (index: number): string | false => index === firstReviewer && groupEdge;

  const onRowKey = (event: KeyboardEvent<HTMLTableRowElement>, agentId: number): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(agentId);
    }
  };

  const emptyText =
    total === 0
      ? 'No agent ran in this range.'
      : 'Nothing matches. Clear the search or pick another filter.';
  return (
    <>
      <table aria-label="Agents" className="w-full border-collapse text-ui leading-[1.5]">
        <thead>
          {firstReviewer < 0 ? null : (
            <tr>
              <th colSpan={plain} className="sticky top-0 z-[1] bg-region" aria-hidden="true" />
              <th
                colSpan={columns.length - plain}
                scope="colgroup"
                className={cx(
                  'sticky top-0 z-[1] px-2.5 pt-[9px] pb-0 text-left font-mono text-micro leading-none font-medium tracking-[0.06em] text-acc-2 uppercase',
                  groupHead,
                  'shadow-[inset_0_2px_0_var(--color-acc-dash),inset_1px_0_0_var(--color-acc-hair)]',
                )}
              >
                Reviewers and verifiers
              </th>
            </tr>
          )}
          <tr>
            {columns.map((column, index) => {
              const placed = cx(
                headCell,
                firstReviewer < 0 ? 'top-0' : 'top-[19px]',
                cellSpacing,
                column.reviewer && groupHead,
                edge(index),
              );
              if (column.key === 'spark') {
                return (
                  <th key={column.key} scope="col" className={placed}>
                    <Tooltip content={column.tip ?? column.label}>
                      <span>{column.label}</span>
                    </Tooltip>
                  </th>
                );
              }
              return (
                <SortableTableHeader
                  key={column.key}
                  as="th"
                  label={column.label}
                  sortKey={column.key}
                  kind={agentColumnKind(column.key)}
                  sort={sort}
                  onSortChange={onSortChange}
                  align={column.number ? 'end' : 'start'}
                  {...(column.tip === undefined ? {} : { tip: column.tip })}
                  className={placed}
                />
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="px-[18px] py-10 text-center text-ui text-dim">
                <span aria-hidden="true">{emptyText}</span>
              </td>
            </tr>
          ) : null}
          {rows.map((row) => {
            const agentId = Number(row.key);
            const on = openId === agentId;
            return (
              <tr
                key={row.key}
                tabIndex={0}
                data-agent-row={row.key}
                aria-label={`${row.name}, open details`}
                {...(on ? { 'aria-current': 'true' as const } : {})}
                onClick={() => onOpen(agentId)}
                onKeyDown={(event) => onRowKey(event, agentId)}
                className="group cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
              >
                {columns.map((column, index) => (
                  <td
                    key={column.key}
                    className={cx(
                      cellSpacing,
                      'border-b border-line py-2 whitespace-nowrap',
                      column.number && 'text-right font-mono tabular-nums',
                      column.className,
                      on
                        ? 'bg-hover'
                        : cx(column.reviewer && groupCell, 'group-hover:bg-surface-2'),
                      edge(index),
                      on && index === 0 && 'shadow-[inset_2px_0_0_var(--color-acc)]',
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <EmptyAnnouncement text={rows.length === 0 ? emptyText : null} />
    </>
  );
};
