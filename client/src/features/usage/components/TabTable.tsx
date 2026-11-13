import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useId } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';
import { SearchBox } from '@/components/ui/SearchBox';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';

import type { SortOption } from '../logic/cards';
import type { Chip, Clock, ColumnChoice, DataColumn, TableView } from '../logic/tableColumns';
import {
  chipOf,
  filterRows,
  formatCell,
  kindOfFormat,
  sortTableRows,
  visibleColumns,
} from '../logic/tableColumns';
import { pickRowId } from '../logic/usePickedRow';
import { ColumnsControl } from './ColumnsControl';
import { EmptyAnnouncement } from './Notes';
import { TabCards } from './TabCards';
import { cellSpacing, groupCell, groupEdge, groupHead, headBase } from './tableStyles';

/*
 * A tab's table (docs/mockups/usage.html, `gtable`): a heading, a tools row (search, filter chips with
 * their counts, the Columns control), then the rows as a table, or on a phone a Sort row and one
 * card per row. A tab gives it a `TabTableSpec` (columns, chips, how a row reads) and the rows; the
 * search, the chip, the order and the columns chosen are the page's (`useTableViews`), so they
 * outlive a change of tab. A click, Enter or Space on a row picks it for the side panel.
 */

export interface TabTableSpec<Row> {
  /** Names the table in the page's memory of it (`useTableViews`) and in the side panel. */
  readonly id: string;
  readonly title: string;
  /** The line beside the heading: text, with any code in it set in the mono face. */
  readonly sub?: ReactNode;
  /** The rows' plural, for the search box ("Search agents"); null for a table with no search. */
  readonly searchNoun: string | null;
  readonly columns: ReadonlyArray<DataColumn<Row>>;
  readonly chips: ReadonlyArray<Chip<Row>>;
  /** The order before the user picks one. */
  readonly sort: SortState;
  readonly rowKey: (row: Row) => string;
  /** The row's name: what its row is called, and what the search matches unless `searchText` says more. */
  readonly rowName: (row: Row) => string;
  /** What the search matches, where more than the name should (a kind's meaning, a block's plan and reason). */
  readonly searchText?: (row: Row) => string;
  /** The first cell: the name, with whatever sits beside it. */
  readonly nameCell: (row: Row) => ReactNode;
  /** A chip after the name in the table, and at the right edge of the name's line on a phone card. */
  readonly chip?: (row: Row) => ReactNode;
  /** What an empty range says. */
  readonly empty: string;
}

export interface TabTableProps<Row> {
  readonly spec: TabTableSpec<Row>;
  readonly rows: ReadonlyArray<Row>;
  readonly view: TableView;
  readonly onView: (change: Partial<TableView>) => void;
  readonly choice: ColumnChoice;
  readonly onChoice: (choice: ColumnChoice) => void;
  readonly selectedKey: string | null;
  readonly onSelect: (key: string) => void;
  readonly phone: boolean;
  /** What a `when` figure reads against. */
  readonly clock: Clock;
}

/** A section's heading and the line beside it (the mockup's section head), for a table and for a chart. */
export const SectionHead = ({
  id,
  title,
  sub,
}: {
  readonly id: string;
  readonly title: string;
  readonly sub?: ReactNode | undefined;
}): ReactElement => (
  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-[18px] pt-3.5 pb-0.5 max-[700px]:px-3.5">
    <h3 id={id} className="m-0 text-body leading-[1.3] font-semibold">
      {title}
    </h3>
    {sub === undefined ? null : <p className="m-0 text-label leading-[1.45] text-dim">{sub}</p>}
  </div>
);

const chipClass =
  'max-[700px]:inline-flex max-[700px]:min-h-10 max-[700px]:flex-none max-[700px]:items-center';

const Cell = <Row,>({
  spec,
  column,
  row,
  clock,
}: {
  readonly spec: TabTableSpec<Row>;
  readonly column: DataColumn<Row>;
  readonly row: Row;
  readonly clock: Clock;
}): ReactNode => {
  if (column.key === 'name') {
    return (
      <span className="flex min-w-0 items-center gap-2">
        {spec.nameCell(row)}
        {spec.chip?.(row)}
      </span>
    );
  }
  if (column.cell !== undefined) {
    return column.cell(row);
  }
  return (
    formatCell(column.format, column.value(row), clock) ?? <span className="text-faint">·</span>
  );
};

export const TabTable = <Row,>({
  spec,
  rows: all,
  view,
  onView,
  choice,
  onChoice,
  selectedKey,
  onSelect,
  phone,
  clock,
}: TabTableProps<Row>): ReactElement => {
  const headingId = useId();
  const chip = chipOf(spec.chips, view.chip);
  const sort = view.sort ?? spec.sort;
  const columns = visibleColumns(spec.columns, choice);
  const rows = sortTableRows(
    filterRows(all, chip, view.query, spec.searchText ?? spec.rowName),
    spec.columns,
    sort,
  );
  const emptyText =
    all.length === 0 ? spec.empty : 'Nothing matches. Clear the search or pick another filter.';
  const grouped = columns.some((column) => column.group !== undefined);
  const edge = (index: number): boolean => {
    const group = columns[index]?.group;
    return group !== undefined && columns[index - 1]?.group !== group;
  };
  const onRowKey = (event: KeyboardEvent<HTMLTableRowElement>, key: string): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect(key);
    }
  };
  // groups of neighbouring columns, for the heading row over the headers
  const groups = columns.reduce<Array<{ name: string | undefined; span: number }>>(
    (held, column) => {
      const last = held.at(-1);
      if (last !== undefined && last.name === column.group) {
        last.span += 1;
        return held;
      }
      return [...held, { name: column.group, span: 1 }];
    },
    [],
  );
  const sortOptions: ReadonlyArray<SortOption> = columns
    .filter((column) => column.sortable !== false)
    .map((column) => ({
      key: column.key,
      label: column.label,
      text: kindOfFormat(column.format) === 'text',
    }));
  return (
    <section aria-labelledby={headingId} className="border-t border-line">
      <SectionHead id={headingId} title={spec.title} sub={spec.sub} />
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 px-[18px] py-2 max-[700px]:px-3.5">
        {spec.searchNoun === null ? null : (
          <SearchBox
            aria-label={`Search ${spec.searchNoun}`}
            placeholder={`Search ${spec.searchNoun}`}
            value={view.query}
            onValueChange={(query) => onView({ query })}
            className="w-[220px] max-[700px]:w-full max-[700px]:py-0 max-[700px]:[&_input]:min-h-10"
          />
        )}
        {spec.chips.length < 2 ? null : (
          <div
            role="group"
            aria-label={`Filter ${spec.title}`}
            className="flex flex-wrap gap-0.5 max-[700px]:max-w-full max-[700px]:[scrollbar-width:none] max-[700px]:flex-nowrap max-[700px]:overflow-x-auto"
          >
            {spec.chips.map((one) => (
              <FilterChip
                key={one.id}
                pressed={chip?.id === one.id}
                onPressedChange={(pressed) => onView({ chip: pressed ? one.id : 'all' })}
                count={one.keeps === undefined ? all.length : all.filter(one.keeps).length}
                className={chipClass}
                {...(one.tip === undefined ? {} : { tip: one.tip })}
              >
                {one.label}
              </FilterChip>
            ))}
          </div>
        )}
        <ColumnsControl
          columns={
            phone ? spec.columns.filter((column) => column.tableOnly !== true) : spec.columns
          }
          choice={choice}
          onChange={onChoice}
          {...(phone ? {} : { className: 'ml-auto' })}
        />
      </div>
      {phone ? (
        <TabCards
          spec={spec}
          columns={columns}
          rows={rows}
          sort={sort}
          sortOptions={sortOptions}
          onSortChange={(next) => onView({ sort: next })}
          emptyText={emptyText}
          selectedKey={selectedKey}
          onSelect={onSelect}
          clock={clock}
        />
      ) : (
        <div className="overflow-x-auto">
          <table
            aria-labelledby={headingId}
            className="w-full border-collapse text-ui leading-[1.5]"
          >
            <thead>
              {grouped ? (
                <tr>
                  {groups.map((group, index) => (
                    <th
                      key={`${group.name ?? 'plain'}-${index}`}
                      colSpan={group.span}
                      scope="colgroup"
                      {...(group.name === undefined ? { 'aria-hidden': true } : {})}
                      className={cx(
                        'px-2.5 pt-[9px] pb-0 text-left font-mono text-micro leading-none font-medium tracking-[0.06em] uppercase',
                        group.name === undefined
                          ? 'bg-region'
                          : cx(
                              groupHead,
                              'text-acc-2 shadow-[inset_0_2px_0_var(--color-acc-dash),inset_1px_0_0_var(--color-acc-hair)]',
                            ),
                      )}
                    >
                      {group.name}
                    </th>
                  ))}
                </tr>
              ) : null}
              <tr>
                {columns.map((column, index) =>
                  column.sortable === false ? (
                    <th
                      key={column.key}
                      scope="col"
                      className={cx(
                        headBase,
                        cellSpacing,
                        column.group !== undefined && groupHead,
                        edge(index) && groupEdge,
                      )}
                    >
                      {column.tip === undefined ? (
                        column.label
                      ) : (
                        <Tooltip content={column.tip}>
                          <span tabIndex={0}>{column.label}</span>
                        </Tooltip>
                      )}
                    </th>
                  ) : (
                    <SortableTableHeader
                      key={column.key}
                      as="th"
                      label={column.label}
                      sortKey={column.key}
                      kind={kindOfFormat(column.format)}
                      sort={sort}
                      onSortChange={(next) => onView({ sort: next })}
                      align={column.format === 'text' ? 'start' : 'end'}
                      {...(column.tip === undefined ? {} : { tip: column.tip })}
                      className={cx(
                        headBase,
                        cellSpacing,
                        column.group !== undefined && groupHead,
                        edge(index) && groupEdge,
                      )}
                    />
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length}
                    className="px-[18px] py-10 text-center text-ui text-dim"
                  >
                    <span aria-hidden="true">{emptyText}</span>
                  </td>
                </tr>
              ) : null}
              {rows.map((row) => {
                const key = spec.rowKey(row);
                const on = selectedKey === key;
                return (
                  <tr
                    key={key}
                    tabIndex={0}
                    data-pick-row={pickRowId(spec.id, key)}
                    aria-label={`${spec.rowName(row)}, open details`}
                    {...(on ? { 'aria-current': 'true' as const } : {})}
                    onClick={() => onSelect(key)}
                    onKeyDown={(event) => onRowKey(event, key)}
                    className="group cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
                  >
                    {columns.map((column, index) => (
                      <td
                        key={column.key}
                        className={cx(
                          cellSpacing,
                          'border-b border-line py-2',
                          column.wide === true || column.wrap === true
                            ? 'max-w-[360px] min-w-[220px] text-dim'
                            : 'whitespace-nowrap',
                          column.format !== 'text' && 'text-right font-mono tabular-nums',
                          column.mono === true && 'font-mono',
                          column.muted === true && 'text-faint',
                          on
                            ? 'bg-hover'
                            : cx(
                                column.group !== undefined && groupCell,
                                'group-hover:bg-surface-2',
                              ),
                          edge(index) && groupEdge,
                          on && index === 0 && 'shadow-[inset_2px_0_0_var(--color-acc)]',
                        )}
                      >
                        <Cell spec={spec} column={column} row={row} clock={clock} />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <EmptyAnnouncement text={rows.length === 0 ? emptyText : null} />
    </section>
  );
};
