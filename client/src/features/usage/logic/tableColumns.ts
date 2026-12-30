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

export type Stat = 'total' | 'avg' | 'median' | 'p95';

export const stats: ReadonlyArray<Stat> = ['total', 'avg', 'median', 'p95'];

const statWords: Readonly<Record<Stat, string>> = {
  total: 'total',
  avg: 'average',
  median: 'median',
  p95: '95th percentile',
};

export const statHeads: Readonly<Record<Stat, string>> = {
  total: 'Total',
  avg: 'Avg',
  median: 'Median',
  p95: 'p95',
};

export interface ColumnMeta {
  readonly key: string;
  readonly label: string;
  readonly menuLabel?: string;
  readonly figure?: { readonly name: string; readonly stat: Stat };
  readonly defaultOn?: boolean;
}

export type ColumnChoice = Readonly<Record<string, boolean>>;

export const columnShown = (choice: ColumnChoice, column: ColumnMeta): boolean =>
  choice[column.key] ?? column.defaultOn !== false;

export const visibleColumns = <Column extends ColumnMeta>(
  columns: ReadonlyArray<Column>,
  choice: ColumnChoice,
): Array<Column> => columns.filter((column, index) => index === 0 || columnShown(choice, column));

export const optionalColumns = <Column extends ColumnMeta>(
  columns: ReadonlyArray<Column>,
): Array<Column> => columns.slice(1);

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

export interface MenuRow {
  readonly name: string;
  readonly variants: Readonly<Partial<Record<Stat, ColumnMeta>>>;
  readonly single: ColumnMeta | null;
}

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

export const checkName = (column: ColumnMeta): string =>
  column.figure === undefined
    ? (column.menuLabel ?? column.label)
    : `${column.figure.name}, ${statWords[column.figure.stat]}`;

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

export interface Clock {
  readonly timeZone: string;
  readonly now: number;
}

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

export interface DataColumn<Row> extends ColumnMeta {
  readonly format: CellFormat;
  readonly value: (row: Row) => number | string | null;
  readonly group?: string;
  readonly tip?: string;
  readonly wide?: boolean;
  readonly wrap?: boolean;
  readonly cell?: (row: Row) => ReactNode;
  readonly sortable?: boolean;
  readonly mono?: boolean;
  readonly muted?: boolean;
  readonly tableOnly?: boolean;
  readonly noPanel?: boolean;
}

export interface FigureSpec<Row> {
  readonly key: string;
  readonly name: string;
  readonly totalLabel?: string;
  readonly spread: (row: Row) => UsageSpread | null;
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

export interface Chip<Row> {
  readonly id: string;
  readonly label: string;
  readonly tip?: string;
  readonly keeps?: (row: Row) => boolean;
}

export interface TableView {
  readonly query: string;
  readonly chip: string;
  readonly sort: SortState | null;
}

export const freshView: TableView = { query: '', chip: 'all', sort: null };

export const chipOf = <Row>(chips: ReadonlyArray<Chip<Row>>, id: string): Chip<Row> | undefined =>
  chips.find((chip) => chip.id === id) ?? chips[0];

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
