import type { TokensPerPercent } from '@shared/validation/PlanLimits';
import type { UsageTotals } from '@shared/validation/UsageStats';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';

import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { formatUsdMicros } from '@/lib/duration';
import type { SortKind, SortState } from '@/lib/sort';

import type { UsageScope } from '../api/queries';
import type { ExpandableRow } from '../api/useExpansion';
import { useExpansion } from '../api/useExpansion';
import type { ExpansionLine } from '../logic/expansion';
import { formatUsageSecs, formatUsageTokens, formatWeekShare } from '../logic/format';
import type { ColumnChoice, ColumnMeta } from '../logic/tableColumns';
import { visibleColumns } from '../logic/tableColumns';
import { LineFindings } from './LineFindings';
import { ModelChip } from './ModelChip';
import { EmptyAnnouncement, LiveRegion, LoadingLine } from './Notes';
import { StatusBadge } from './StatusBadge';
import { cellSpacing, headCell } from './tableStyles';

/*
 * The Chats, Tasks and Plans lenses' table (docs/mockups/usage.html, `table.t` with `subRows`): one
 * row per chat, task or plan, a click, Enter or Space on a row opening what it is made of beneath
 * it, and the "outside" row last, so the tokens, time and cost columns add up to the Tokens tile.
 * The columns drawn are the ones the Columns menu leaves on (the name always).
 */

/** The columns the open row's lines line up under, and the outside row fills. */
export type Slot = 'tokens' | 'ofWeek' | 'secs' | 'cost' | 'status';

export interface TableColumn<Row> extends ColumnMeta {
  /** Whether a click on the header orders by it. */
  readonly sortable: boolean;
  readonly number?: boolean;
  readonly tip?: string;
  readonly className?: string;
  readonly slot?: Slot;
  /** The cell's content; `open` is whether the row is open, for the first cell's chevron. */
  readonly cell: (row: Row, open: boolean) => ReactNode;
}

export interface TableRow {
  readonly key: string;
  readonly name: string;
}

/** "≈ 0.4%", or "learning" while the estimate has too few reports. */
export const OfWeek = ({
  tokens,
  per,
}: {
  readonly tokens: number;
  readonly per: TokensPerPercent | null;
}): ReactElement => (
  <>{formatWeekShare(tokens, per) ?? <span className="text-faint">learning</span>}</>
);

const subCell = 'border-b border-line bg-bg py-1.5 text-label whitespace-nowrap';

const Tree = ({ depth }: { readonly depth: number }): ReactElement => (
  <span
    aria-hidden="true"
    className="inline-block flex-none pr-0.5 text-right font-mono text-small text-faint"
    style={{ width: depth * 18 }}
  >
    {depth > 0 ? '└' : ''}
  </span>
);

const SubRow = ({
  line,
  columns,
  per,
  statusColumn,
}: {
  readonly line: ExpansionLine;
  readonly columns: ReadonlyArray<TableColumn<never>>;
  readonly per: TokensPerPercent | null;
  /** Plans put a task's chip in the status column; the others put it after the name. */
  readonly statusColumn: boolean;
}): ReactElement => {
  // the lines line up under the first column that holds a figure; with none shown, the name takes the row
  const found = columns.findIndex((column) => column.slot !== undefined);
  const first = found < 0 ? columns.length : found;
  const cell = (column: TableColumn<never>): ReactNode => {
    if (column.slot === 'tokens') {
      return formatUsageTokens(line.tokens);
    }
    if (column.slot === 'ofWeek') {
      return <OfWeek tokens={line.tokens} per={per} />;
    }
    if (column.slot === 'secs') {
      return formatUsageSecs(line.secs);
    }
    if (column.slot === 'status' && statusColumn && line.chip !== null) {
      return <StatusBadge chip={line.chip} />;
    }
    return null;
  };
  const findings = line.findings.length > 0;
  return (
    <>
      <tr>
        <td colSpan={first} className={cx(subCell, cellSpacing, findings && 'border-b-0')}>
          <span className="flex min-w-0 items-center gap-2 pl-[22px]">
            <Tree depth={line.depth} />
            {line.agent === null ? (
              <span>{line.name}</span>
            ) : (
              <>
                <b className="font-medium">{line.name}</b>
                <ModelChip row={line.agent} />
              </>
            )}
            {line.note === null ? null : <span className="text-faint">{line.note}</span>}
            {statusColumn || line.chip === null ? null : <StatusBadge chip={line.chip} />}
          </span>
        </td>
        {columns.slice(first).map((column) => (
          <td
            key={column.key}
            className={cx(
              subCell,
              cellSpacing,
              findings && 'border-b-0',
              column.number === true && 'text-right font-mono tabular-nums',
              column.slot === 'ofWeek' && 'text-dim',
              // a verifier that spent nothing on this card in the range
              line.tokens === 0 && line.secs === 0 && 'text-faint',
            )}
          >
            {cell(column)}
          </td>
        ))}
      </tr>
      {findings ? (
        <tr>
          <td
            colSpan={columns.length}
            className="border-b border-line bg-bg pt-0.5 pr-[18px] pb-2 pl-10"
          >
            <LineFindings name={line.name} findings={line.findings} />
          </td>
        </tr>
      ) : null}
    </>
  );
};

/** The lines beneath an open row, or the line saying they are loading or could not be read. */
const OpenRows = ({
  open,
  columns,
  scope,
  per,
}: {
  readonly open: ExpandableRow;
  readonly columns: ReadonlyArray<TableColumn<never>>;
  /** What the open rows' details are read for. */
  readonly scope: UsageScope;
  readonly per: TokensPerPercent | null;
}): ReactElement => {
  const expansion = useExpansion(open, scope);
  if (expansion.phase !== 'ready') {
    return (
      <tr>
        <td colSpan={columns.length} className={cx(subCell, cellSpacing, 'text-dim')}>
          <span className="flex items-center gap-2 pl-[22px]">
            <LiveRegion role="status" className="flex items-center gap-2">
              {expansion.phase === 'loading' ? <LoadingLine name={open.row.name} /> : null}
            </LiveRegion>
            <LiveRegion role="alert" className="flex items-center gap-2">
              {expansion.phase === 'failed' ? (
                <>
                  {expansion.message}
                  <button
                    type="button"
                    onClick={expansion.retry}
                    className="cursor-pointer rounded-control border-0 bg-surface-2 px-2 py-1 text-label text-fg hover:bg-hover"
                  >
                    Try again
                  </button>
                </>
              ) : null}
            </LiveRegion>
          </span>
        </td>
      </tr>
    );
  }
  return (
    <>
      {expansion.sections.map((section) => (
        <SectionRows
          key={section.head ?? 'lines'}
          head={section.head}
          lines={section.lines}
          columns={columns}
          per={per}
          statusColumn={open.lens === 'plans'}
        />
      ))}
    </>
  );
};

const SectionRows = ({
  head,
  lines,
  columns,
  per,
  statusColumn,
}: {
  readonly head: string | null;
  readonly lines: ReadonlyArray<ExpansionLine>;
  readonly columns: ReadonlyArray<TableColumn<never>>;
  readonly per: TokensPerPercent | null;
  readonly statusColumn: boolean;
}): ReactElement => (
  <>
    {head === null ? null : (
      <tr>
        <td
          colSpan={columns.length}
          className="bg-bg pt-2 pb-1 pl-10 font-mono text-micro leading-none font-medium tracking-[0.06em] text-faint uppercase"
        >
          {head}
        </td>
      </tr>
    )}
    {lines.map((line) => (
      <SubRow key={line.key} line={line} columns={columns} per={per} statusColumn={statusColumn} />
    ))}
  </>
);

interface LensTableProps<Row extends TableRow> {
  /** The table's accessible name: the lens. */
  readonly label: string;
  /** Every column the lens can draw, in order; the table draws the ones `choice` leaves on. */
  readonly columns: ReadonlyArray<TableColumn<Row>>;
  readonly choice: ColumnChoice;
  readonly kindOf: (key: string) => SortKind;
  readonly rows: ReadonlyArray<Row>;
  /** Says why the list is empty. */
  readonly emptyText: string;
  readonly outside: UsageTotals | null;
  readonly outsideRow: { readonly label: string; readonly tip: string };
  readonly per: TokensPerPercent | null;
  readonly sort: SortState;
  readonly onSortChange: (sort: SortState) => void;
  readonly openKeys: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  /** The row as an expansion reads it. */
  readonly expandable: (row: Row) => ExpandableRow;
  /** What the open rows' details are read for. */
  readonly scope: UsageScope;
}

export const LensTable = <Row extends TableRow>({
  label,
  columns: all,
  choice,
  kindOf,
  rows,
  emptyText,
  outside,
  outsideRow,
  per,
  sort,
  onSortChange,
  openKeys,
  onToggle,
  expandable,
  scope,
}: LensTableProps<Row>): ReactElement => {
  const columns = visibleColumns(all, choice);
  const onRowKey = (event: KeyboardEvent<HTMLTableRowElement>, key: string): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onToggle(key);
    }
  };
  const outsideCell = (column: TableColumn<Row>, outsideTotals: UsageTotals): ReactNode => {
    if (column.slot === 'tokens') {
      return formatUsageTokens(outsideTotals.tokens);
    }
    if (column.slot === 'ofWeek') {
      return <OfWeek tokens={outsideTotals.tokens} per={per} />;
    }
    if (column.slot === 'secs') {
      return formatUsageSecs(outsideTotals.secs);
    }
    if (column.slot === 'cost') {
      return formatUsdMicros(outsideTotals.costMicros);
    }
    return null;
  };
  return (
    <>
      <table aria-label={label} className="w-full border-collapse text-ui">
        <thead>
          <tr>
            {columns.map((column) =>
              column.sortable ? (
                <SortableTableHeader
                  key={column.key}
                  as="th"
                  label={column.label}
                  sortKey={column.key}
                  kind={kindOf(column.key)}
                  sort={sort}
                  onSortChange={onSortChange}
                  align={column.number === true ? 'end' : 'start'}
                  {...(column.tip === undefined ? {} : { tip: column.tip })}
                  className={cx(headCell, 'top-0', cellSpacing)}
                />
              ) : (
                <th key={column.key} scope="col" className={cx(headCell, 'top-0', cellSpacing)}>
                  {column.label}
                </th>
              ),
            )}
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
            const open = openKeys.has(row.key);
            return (
              <RowAndOpen
                key={row.key}
                row={row}
                open={open}
                columns={columns}
                onToggle={onToggle}
                onRowKey={onRowKey}
                expandable={expandable}
                per={per}
                scope={scope}
              />
            );
          })}
          {outside === null ? null : (
            <tr>
              {columns.map((column, index) => (
                <td
                  key={column.key}
                  className={cx(
                    cellSpacing,
                    'border-t border-b border-t-line-solid border-b-line py-2 whitespace-nowrap text-dim',
                    column.number === true && 'text-right font-mono tabular-nums',
                  )}
                >
                  {index === 0 ? (
                    <Tooltip content={outsideRow.tip}>
                      <span tabIndex={0}>{outsideRow.label}</span>
                    </Tooltip>
                  ) : (
                    outsideCell(column, outside)
                  )}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
      <EmptyAnnouncement text={rows.length === 0 ? emptyText : null} />
    </>
  );
};

const RowAndOpen = <Row extends TableRow>({
  row,
  open,
  columns,
  onToggle,
  onRowKey,
  expandable,
  per,
  scope,
}: {
  readonly row: Row;
  readonly open: boolean;
  readonly columns: ReadonlyArray<TableColumn<Row>>;
  readonly onToggle: (key: string) => void;
  readonly onRowKey: (event: KeyboardEvent<HTMLTableRowElement>, key: string) => void;
  readonly expandable: (row: Row) => ExpandableRow;
  readonly per: TokensPerPercent | null;
  /** What the open rows' details are read for. */
  readonly scope: UsageScope;
}): ReactElement => (
  <>
    <tr
      tabIndex={0}
      aria-expanded={open}
      aria-label={row.name}
      onClick={() => onToggle(row.key)}
      onKeyDown={(event) => onRowKey(event, row.key)}
      className="group cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
    >
      {columns.map((column) => (
        <td
          key={column.key}
          className={cx(
            cellSpacing,
            'border-b border-line py-2 whitespace-nowrap group-hover:bg-surface-2',
            column.number === true && 'text-right font-mono tabular-nums',
            column.className,
          )}
        >
          {column.cell(row, open)}
        </td>
      ))}
    </tr>
    {open ? <OpenRows open={expandable(row)} columns={columns} scope={scope} per={per} /> : null}
  </>
);

/** The first cell of a lens's row: the chevron that turns when the row opens, and its name. */
export const NameCell = ({
  name,
  open,
}: {
  readonly name: string;
  readonly open: boolean;
}): ReactElement => (
  <span className="flex min-w-0 items-center gap-2">
    <Chevron open={open} />
    <b className="max-w-[340px] truncate font-medium">{name}</b>
  </span>
);

export const Chevron = ({ open }: { readonly open: boolean }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'w-3 flex-none font-mono text-small text-faint transition-transform duration-[120ms]',
      open && 'rotate-90',
    )}
  >
    ›
  </span>
);
