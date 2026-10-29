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

/** Returns a sorted copy of `rows`; a stable sort, so ties keep their incoming order. */
export const sortRows = <Row>(
  rows: ReadonlyArray<Row>,
  cell: (row: Row) => number | string,
  kind: SortKind,
  direction: SortDirection,
): Array<Row> => [...rows].sort((a, b) => compareCells(cell(a), cell(b), kind, direction));
