import type { ReactElement } from 'react';
import { useId } from 'react';

import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';

import type { SortOption } from '../logic/cards';
import type { Clock, DataColumn } from '../logic/tableColumns';
import { formatCell } from '../logic/tableColumns';
import { pickRowId } from '../logic/usePickedRow';
import { SortRow } from './LensCards';
import type { TabTableSpec } from './TabTable';

const cardLabel = <Row,>(column: DataColumn<Row>): string =>
  column.figure === undefined ? (column.menuLabel ?? column.label) : column.label;

const Card = <Row,>({
  spec,
  row,
  figures,
  texts,
  open,
  onSelect,
  clock,
}: {
  readonly spec: TabTableSpec<Row>;
  readonly row: Row;
  readonly figures: ReadonlyArray<DataColumn<Row>>;
  readonly texts: ReadonlyArray<DataColumn<Row>>;
  readonly open: boolean;
  readonly onSelect: (key: string) => void;
  readonly clock: Clock;
}): ReactElement => {
  const key = spec.rowKey(row);
  const nameId = useId();
  const figuresId = useId();
  return (
    <li className="border-b border-line">
      <button
        type="button"
        aria-label={`${spec.rowName(row)}, ${open ? 'close' : 'open'} details`}
        aria-describedby={`${nameId} ${figuresId}`}
        data-pick-row={pickRowId(spec.id, key)}
        {...(open ? { 'aria-current': 'true' as const } : {})}
        onClick={() => onSelect(key)}
        className="grid w-full cursor-pointer gap-2 border-0 bg-transparent px-3.5 py-3 text-left text-ui text-fg aria-[current=true]:bg-hover"
      >
        <span id={nameId} className="flex min-w-0 items-center gap-2">
          {spec.nameCell(row)}
          <span className="flex-1" />
          {spec.chip?.(row)}
        </span>
        <span id={figuresId} className="contents">
          {texts.map((column) => {
            const text = formatCell(column.format, column.value(row), clock);
            return text === null ? null : (
              <span
                key={column.key}
                className={cx(
                  'text-label leading-[1.45] text-dim',
                  column.mono === true && 'font-mono',
                )}
              >
                {text}
              </span>
            );
          })}
          {figures.length === 0 ? null : (
            <span className="grid grid-cols-3 gap-x-2 gap-y-2.5">
              {figures.map((column) => (
                <span
                  key={column.key}
                  className={cx(
                    'grid min-w-0 gap-[3px] overflow-hidden font-mono text-row leading-[1.1] font-medium text-ellipsis tabular-nums',
                    column.muted === true && 'text-faint',
                  )}
                >
                  <em className="truncate font-sans text-micro leading-[1.2] font-normal text-faint not-italic">
                    {cardLabel(column)}
                  </em>{' '}
                  {column.cell === undefined
                    ? (formatCell(column.format, column.value(row), clock) ?? (
                        <span className="text-faint">·</span>
                      ))
                    : column.cell(row)}
                  <span className="sr-only">, </span>
                </span>
              ))}
            </span>
          )}
        </span>
      </button>
    </li>
  );
};

export const TabCards = <Row,>({
  spec,
  columns,
  rows,
  sort,
  sortOptions,
  onSortChange,
  emptyText,
  selectedKey,
  onSelect,
  clock,
}: {
  readonly spec: TabTableSpec<Row>;
  readonly columns: ReadonlyArray<DataColumn<Row>>;
  readonly rows: ReadonlyArray<Row>;
  readonly sort: SortState;
  readonly sortOptions: ReadonlyArray<SortOption>;
  readonly onSortChange: (sort: SortState) => void;
  readonly emptyText: string;
  readonly selectedKey: string | null;
  readonly onSelect: (key: string) => void;
  readonly clock: Clock;
}): ReactElement => {
  const shown = columns.slice(1).filter((column) => column.tableOnly !== true);
  const figures = shown.filter((column) => column.wide !== true);
  const texts = shown.filter((column) => column.wide === true);
  return (
    <>
      <SortRow options={sortOptions} sort={sort} onSortChange={onSortChange} />
      <ul aria-label={spec.title} className="m-0 grid list-none p-0">
        {rows.length === 0 ? (
          <li aria-hidden="true" className="px-[18px] py-10 text-center text-ui text-dim">
            {emptyText}
          </li>
        ) : null}
        {rows.map((row) => (
          <Card
            key={spec.rowKey(row)}
            spec={spec}
            row={row}
            figures={figures}
            texts={texts}
            open={selectedKey === spec.rowKey(row)}
            onSelect={onSelect}
            clock={clock}
          />
        ))}
      </ul>
    </>
  );
};
