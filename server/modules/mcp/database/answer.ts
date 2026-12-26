import type { QueryLimits } from './limits';

export interface RowAnswer {
  columns: Array<string>;
  rows: Array<Array<unknown>>;
  truncated: boolean;
  truncatedBecause?: string;
}

const CUT_MARKER = '…[cut]';

const cutText = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : `${text.slice(0, maxChars)}${CUT_MARKER}`;

export const cellOf = (value: unknown, maxChars: number): unknown => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return cutText(value, maxChars);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Uint8Array) {
    return cutText(`\\x${Buffer.from(value).toString('hex')}`, maxChars);
  }
  const text = JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === 'bigint' ? inner.toString() : inner,
  ) as string | undefined;
  if (text === undefined) return null;
  return text.length <= maxChars ? (JSON.parse(text) as unknown) : cutText(text, maxChars);
};

export class RowSink {
  readonly #limits: QueryLimits;
  readonly #rows: Array<Array<unknown>> = [];
  #bytes = 0;
  #because: string | null = null;

  constructor(limits: QueryLimits) {
    this.#limits = limits;
  }

  get full(): boolean {
    return this.#because !== null;
  }

  push(row: Array<unknown>): boolean {
    if (this.#because !== null) return false;
    if (this.#rows.length >= this.#limits.maxRows) {
      this.#because = `the result has more than ${this.#limits.maxRows} rows`;
      return false;
    }
    const cells = row.map((value) => cellOf(value, this.#limits.maxCellChars));
    const rowBytes = JSON.stringify(cells).length;
    if (this.#bytes + rowBytes > this.#limits.maxBytes && this.#rows.length > 0) {
      this.#because = `the result is larger than ${this.#limits.maxBytes} bytes`;
      return false;
    }
    this.#bytes += rowBytes;
    this.#rows.push(cells);
    return true;
  }

  answer(columns: Array<string>): RowAnswer {
    return {
      columns,
      rows: this.#rows,
      truncated: this.#because !== null,
      ...(this.#because === null
        ? {}
        : {
            truncatedBecause: `${this.#because}; the rest was not read. Narrow the query (a WHERE, a LIMIT, fewer columns)`,
          }),
    };
  }
}
