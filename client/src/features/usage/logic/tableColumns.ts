import type { UsageSpread } from '@shared/validation/UsageStats';
import type { ReactNode } from 'react';

import type { SortKind, SortState } from '@/lib/sort';
import { compareCells } from '@/lib/sort';

import {
  formatChangeRatio,
  formatCount,
  formatHours,
  formatMs,
  formatRate,
  formatSigned,
  formatTd,
  formatUsageSecs,
  formatUsageTokens,
  formatUsd,
  runTime,
} from './format';

/*
 * What every Usage table shares (docs/mockups/usage.html, `gtable` and `colsControl`): a
 * table is a list of columns and rows, never markup. A column names its header, its value, how the
 * value reads and which group of columns it sits in; a figure that a row can show as a total, an
 * average, a median and a 95th percentile is one column per variant, grouped in the Columns menu on
 * one row. `defaultOn: false` keeps a column hidden until the Columns menu turns it on. Search,
 * the filter chips and the sort are pure functions of the rows and columns, so a later tab is a column
 * list and the components draw it.
 */

export type Stat = 'total' | 'avg' | 'median' | 'p95';

export const stats: ReadonlyArray<Stat> = ['total', 'avg', 'median', 'p95'];

/** The word a variant goes by in a header's tooltip and a checkbox's name. */
const statWords: Readonly<Record<Stat, string>> = {
  total: 'total',
  avg: 'average',
  median: 'median',
  p95: '95th percentile',
};

/** The Columns menu's heading over each variant's checkboxes, in `stats` order. */
export const statHeads: Readonly<Record<Stat, string>> = {
  total: 'Total',
  avg: 'Avg',
  median: 'Median',
  p95: 'p95',
};

/** What a column is, for the Columns menu: tables of any kind draw it from this alone. */
export interface ColumnMeta {
  readonly key: string;
  /** The header. */
  readonly label: string;
  /** The name where the header leans on its neighbours (the Columns menu, a phone card). */
  readonly menuLabel?: string;
  /** The figure this column is a variant of; columns of one figure share one row of the menu. */
  readonly figure?: { readonly name: string; readonly stat: Stat };
  /** False: hidden until the Columns menu turns it on. */
  readonly defaultOn?: boolean;
}

/** What the user turned on or off in a table's Columns menu, by column key; the rest keep their default. */
export type ColumnChoice = Readonly<Record<string, boolean>>;

export const columnShown = (choice: ColumnChoice, column: ColumnMeta): boolean =>
  choice[column.key] ?? column.defaultOn !== false;

/** The columns the table draws: the first (the name) always, the rest as chosen. */
export const visibleColumns = <Column extends ColumnMeta>(
  columns: ReadonlyArray<Column>,
  choice: ColumnChoice,
): Array<Column> => columns.filter((column, index) => index === 0 || columnShown(choice, column));

/** The columns the menu offers: every one but the name. */
export const optionalColumns = <Column extends ColumnMeta>(
  columns: ReadonlyArray<Column>,
): Array<Column> => columns.slice(1);

/** "14 of 30" on the Columns button. */
export const shownCount = (
  columns: ReadonlyArray<ColumnMeta>,
  choice: ColumnChoice,
): { readonly shown: number; readonly of: number } => {
  const offered = optionalColumns(columns);
  return {
    shown: offered.filter((column) => columnShown(choice, column)).length,
    of: offered.length,
  };
};

/** One row of the Columns menu: a figure with its variants, or a single column. */
export interface MenuRow {
  readonly name: string;
  /** The variants a figure offers, by stat; empty for a single column. */
  readonly variants: Readonly<Partial<Record<Stat, ColumnMeta>>>;
  /** The column of a row that is not a figure's variants. */
  readonly single: ColumnMeta | null;
}

/** The menu's rows in column order: a figure's variants gather on the row of its first variant. */
export const menuRows = (columns: ReadonlyArray<ColumnMeta>): Array<MenuRow> => {
  const rows: Array<{
    name: string;
    variants: Partial<Record<Stat, ColumnMeta>>;
    single: ColumnMeta | null;
  }> = [];
  for (const column of optionalColumns(columns)) {
    const { figure } = column;
    if (figure === undefined) {
      rows.push({ name: column.menuLabel ?? column.label, variants: {}, single: column });
      continue;
    }
    const held = rows.find((row) => row.single === null && row.name === figure.name);
    if (held === undefined) {
      rows.push({ name: figure.name, variants: { [figure.stat]: column }, single: null });
    } else {
      held.variants[figure.stat] = column;
    }
  }
  return rows;
};

/** A checkbox's accessible name: "Tokens, average", or the column's menu name. */
export const checkName = (column: ColumnMeta): string =>
  column.figure === undefined
    ? (column.menuLabel ?? column.label)
    : `${column.figure.name}, ${statWords[column.figure.stat]}`;

/* ---------- cells ---------- */

/**
 * How a cell's number reads. `when` is a moment, held as epoch milliseconds so it sorts as a number
 * and reads as `runTime`; `n1` and `n2` are a figure with one or two decimals ("2.5"); `signed` is a
 * change in a count ("+3", "−2"), `change` a change as a share of what it was (0.12 is "+12%");
 * `hours` is agent time in hours ("3.2h"); `td` is the time of one call in milliseconds ("1.5 s",
 * "2m 5s"), `usd` an estimate in dollars ("$0.004").
 */
export type CellFormat =
  | 'text'
  | 'count'
  | 'tokens'
  | 'secs'
  | 'rate'
  | 'ms'
  | 'when'
  | 'n1'
  | 'n2'
  | 'signed'
  | 'change'
  | 'hours'
  | 'td'
  | 'usd';

/** What a moment reads against: the user's time zone and the present ("Today 14:02"). */
export interface Clock {
  readonly timeZone: string;
  readonly now: number;
}

/** A cell's text, or null for a figure the row does not have (drawn as a faint dot). */
export const formatCell = (
  format: CellFormat,
  value: number | string | null,
  clock: Clock,
): string | null => {
  if (value === null || (typeof value === 'number' && Number.isNaN(value))) {
    return null;
  }
  if (format === 'text') {
    return String(value);
  }
  const number = Number(value);
  if (format === 'when') {
    return runTime(new Date(number).toISOString(), clock.timeZone, clock.now);
  }
  const formatters: Record<Exclude<CellFormat, 'text' | 'when'>, (figure: number) => string> = {
    count: formatCount,
    tokens: formatUsageTokens,
    secs: formatUsageSecs,
    rate: formatRate,
    ms: formatMs,
    n1: (figure) => figure.toFixed(1),
    n2: (figure) => figure.toFixed(2),
    signed: formatSigned,
    change: formatChangeRatio,
    hours: formatHours,
    td: formatTd,
    usd: formatUsd,
  };
  return formatters[format](number);
};

export const kindOfFormat = (format: CellFormat): SortKind =>
  format === 'text' ? 'text' : 'number';

/** A column of a table of rows: what its header says and what each row holds under it. */
export interface DataColumn<Row> extends ColumnMeta {
  readonly format: CellFormat;
  /** The cell's value, which is also what the column sorts by; null where the row has none. */
  readonly value: (row: Row) => number | string | null;
  /** The columns of a group sit under one heading, in one tint. */
  readonly group?: string;
  readonly tip?: string;
  /** A long text: on its own line in a phone card and a side panel, not a figure beside the others. */
  readonly wide?: boolean;
  /** A text that may run long: wrapped inside its cell in the table, still a figure beside the others elsewhere. */
  readonly wrap?: boolean;
  /**
   * Draws the cell in the table and on a phone card in place of the formatted value (a small chart,
   * a marker beside the figure); the side panel and the sort still use `value`.
   */
  readonly cell?: (row: Row) => ReactNode;
  /** False: the header does not sort (a chart has no order). */
  readonly sortable?: boolean;
  /** Set in the mono face, for a text that is code (a command). */
  readonly mono?: boolean;
  /** Drawn faint, for a figure that is only an estimate (dollars). */
  readonly muted?: boolean;
  /** Drawn in the table only, left out of the phone card and the side panel (a small chart the panel's own lists replace). */
  readonly tableOnly?: boolean;
  /** Drawn in the table and on a phone card, left out of the side panel (a small chart the panel draws larger itself). */
  readonly noPanel?: boolean;
}

/**
 * A figure that is shown as a total, an average, a median and a 95th percentile (the mockup's
 * figure columns): one column for each variant the row can answer. `on` lists the variants shown at first.
 * A figure with decimals (`n1`, `n2`) totals as a whole number: a count's total is never "12.0".
 */
export interface FigureSpec<Row> {
  /** Prefixes each column's key: "ttft" gives ttft_avg, ttft_median, ttft_p95. */
  readonly key: string;
  /** The figure, as the Columns menu names its row and a variant's header starts. */
  readonly name: string;
  /** The total's header where `name` would read as one run's ("Requests/run" totals as "Requests"). */
  readonly totalLabel?: string;
  /** The row's average, median and 95th percentile; null where it has none. */
  readonly spread: (row: Row) => UsageSpread | null;
  /** The row's total; leave out for a figure that has none (a median time has no total). */
  readonly total?: (row: Row) => number | null;
  readonly format: CellFormat;
  readonly on: ReadonlyArray<Stat>;
  readonly tip: string;
}

const capital = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const spreadHeads: Readonly<Record<Exclude<Stat, 'total'>, string>> = {
  avg: 'avg',
  median: 'med',
  p95: 'p95',
};

export const figureColumns = <Row>(spec: FigureSpec<Row>): Array<DataColumn<Row>> => {
  const { total } = spec;
  const picks: ReadonlyArray<[Stat, (row: Row) => number | null]> = [
    ...(total === undefined ? [] : [['total', total] as [Stat, (row: Row) => number | null]]),
    ['avg', (row) => spec.spread(row)?.avg ?? null],
    ['median', (row) => spec.spread(row)?.median ?? null],
    ['p95', (row) => spec.spread(row)?.p95 ?? null],
  ];
  return picks.map(([stat, value]) => ({
    key: `${spec.key}_${stat}`,
    label: stat === 'total' ? (spec.totalLabel ?? spec.name) : `${spec.name} ${spreadHeads[stat]}`,
    menuLabel:
      stat === 'total' ? (spec.totalLabel ?? spec.name) : `${spec.name}, ${statWords[stat]}`,
    figure: { name: spec.name, stat },
    defaultOn: spec.on.includes(stat),
    format:
      stat === 'total' && (spec.format === 'n1' || spec.format === 'n2') ? 'count' : spec.format,
    value,
    tip: `${stat === 'total' ? '' : `${capital(statWords[stat])}: `}${spec.tip}`,
  }));
};

/* ---------- search, chips, sort ---------- */

export interface Chip<Row> {
  readonly id: string;
  readonly label: string;
  readonly tip?: string;
  /** Which rows the chip keeps; leave out for "All". */
  readonly keeps?: (row: Row) => boolean;
}

/** What the user has done to one table: its search, its chip and its order (null: the table's own). */
export interface TableView {
  readonly query: string;
  readonly chip: string;
  readonly sort: SortState | null;
}

export const freshView: TableView = { query: '', chip: 'all', sort: null };

/** The chip an id names, the first (All) for an id the table does not have. */
export const chipOf = <Row>(chips: ReadonlyArray<Chip<Row>>, id: string): Chip<Row> | undefined =>
  chips.find((chip) => chip.id === id) ?? chips[0];

/** The rows the chip and the search keep; the search matches `text` in any case. */
export const filterRows = <Row>(
  rows: ReadonlyArray<Row>,
  chip: Chip<Row> | undefined,
  query: string,
  text: (row: Row) => string,
): Array<Row> => {
  const words = query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (chip?.keeps?.(row) ?? true) && (words === '' || text(row).toLowerCase().includes(words)),
  );
};

/**
 * The rows in the sort's column order (numbers by value, text A to Z); a row with no figure in the
 * column goes last either way, and ties keep the incoming order. A key that is no column leaves
 * the order as it came.
 */
export const sortTableRows = <Row>(
  rows: ReadonlyArray<Row>,
  columns: ReadonlyArray<DataColumn<Row>>,
  sort: SortState,
): Array<Row> => {
  const column = columns.find((one) => one.key === sort.key);
  if (column === undefined) {
    return [...rows];
  }
  const kind = kindOfFormat(column.format);
  const present = rows.filter((row) => column.value(row) !== null);
  const absent = rows.filter((row) => column.value(row) === null);
  present.sort((a, b) =>
    compareCells(column.value(a) ?? '', column.value(b) ?? '', kind, sort.direction),
  );
  return [...present, ...absent];
};
