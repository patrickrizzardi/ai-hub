export type SortDirection = 'asc' | 'desc';

/** How a column orders: numbers by value (1.9k above 980), text alphabetically. */
export type SortKind = 'number' | 'text';

export interface SortState {
  readonly key: string;
  readonly direction: SortDirection;
}

const suffixMultiplier: Record<string, number> = { k: 1_000, m: 1_000_000 };

/**
 * Reads a displayed quantity as a number: "980" is 980, "1.9k" is 1900, "2.4M" is 2 400 000.
 * Anything unreadable is NaN, which sorts last in either direction.
 */
export const parseQuantity = (value: number | string): number => {
  if (typeof value === 'number') {
    return value;
  }
  const match = /^\s*(-?\d+(?:[.,]\d+)?)\s*([kKmM])?\s*$/.exec(value);
  const [, digits, suffix] = match ?? [];
  if (digits === undefined) {
    return Number.NaN;
  }
  const scale = suffix === undefined ? 1 : (suffixMultiplier[suffix.toLowerCase()] ?? 1);
  return Number.parseFloat(digits.replace(',', '.')) * scale;
};

/**
 * What a header click does: a new column starts in its natural order (numbers high to low, text
 * A to Z), a click on the active column reverses it.
 */
export const nextSort = (current: SortState | null, key: string, kind: SortKind): SortState => {
  if (current?.key === key) {
    return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  }
  return { key, direction: kind === 'number' ? 'desc' : 'asc' };
};

/** Orders two cell values in `direction`; unreadable numbers stay at the bottom either way. */
export const compareCells = (
  a: number | string,
  b: number | string,
  kind: SortKind,
  direction: SortDirection,
): number => {
  const sign = direction === 'asc' ? 1 : -1;
  if (kind === 'text') {
    return sign * String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });
  }
  const left = parseQuantity(a);
  const right = parseQuantity(b);
  const leftUnreadable = Number.isNaN(left);
  const rightUnreadable = Number.isNaN(right);
  if (leftUnreadable && rightUnreadable) {
    return 0;
  }
  if (leftUnreadable || rightUnreadable) {
    return leftUnreadable ? 1 : -1;
  }
  return sign * (left - right);
};

/** How one column reads and orders its rows. */
export interface SortCell<Row> {
  /** The row's cell for this column. */
  readonly value: (row: Row) => number | string;
  readonly kind: SortKind;
  /**
   * Orders rows whose cells tie. It is not reversed with the direction, so the reversed column
   * still lists its ties the way the owner reads them (newest first, A to Z); left out, ties keep
   * their incoming order.
   */
  readonly tieBreak?: (left: Row, right: Row) => number;
}

/**
 * Returns a copy of `rows` ordered by `column` in `direction`, ties by its `tieBreak`. A stable
 * sort. O(n log n) time, O(n) memory.
 */
export const sortByCell = <Row>(
  rows: ReadonlyArray<Row>,
  column: SortCell<Row>,
  direction: SortDirection,
): Array<Row> =>
  [...rows].sort(
    (left, right) =>
      compareCells(column.value(left), column.value(right), column.kind, direction) ||
      (column.tieBreak?.(left, right) ?? 0),
  );

/** Returns a sorted copy of `rows`; a stable sort, so ties keep their incoming order. */
export const sortRows = <Row>(
  rows: ReadonlyArray<Row>,
  cell: (row: Row) => number | string,
  kind: SortKind,
  direction: SortDirection,
): Array<Row> => sortByCell(rows, { value: cell, kind }, direction);

export const compareNames = (left: string, right: string): number =>
  left.localeCompare(right, undefined, { sensitivity: 'base' });

export const byName = <Row extends { readonly name: string }>(
  rows: ReadonlyArray<Row>,
): Array<Row> => [...rows].sort((left, right) => compareNames(left.name, right.name));

interface NewestByOptions {
  readonly idTie?: boolean;
}

export function newestBy<Row extends { readonly id: number }>(
  timestampOf: (row: Row) => string,
): (left: Row, right: Row) => number;
export function newestBy<Row>(
  timestampOf: (row: Row) => string,
  options: { readonly idTie: false },
): (left: Row, right: Row) => number;
export function newestBy<Row extends { readonly id?: number }>(
  timestampOf: (row: Row) => string,
  { idTie = true }: NewestByOptions = {},
): (left: Row, right: Row) => number {
  return (left, right) =>
    Date.parse(timestampOf(right)) - Date.parse(timestampOf(left)) ||
    (idTie ? (right.id ?? 0) - (left.id ?? 0) : 0);
}

export const newestOf = <Row>(
  rows: ReadonlyArray<Row>,
  timestampOf: (row: Row) => string,
): Row | undefined =>
  rows.reduce<Row | undefined>(
    (newest, row) =>
      newest === undefined || Date.parse(timestampOf(row)) > Date.parse(timestampOf(newest))
        ? row
        : newest,
    undefined,
  );
