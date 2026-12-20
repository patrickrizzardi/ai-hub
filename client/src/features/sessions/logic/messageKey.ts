export const deliveredMessageKey = (messageId: string): string => `message-${messageId}`;

interface Keyed {
  readonly key: string;
  readonly index?: number;
}

export const withUniqueKeys = <Row extends Keyed>(rows: ReadonlyArray<Row>): Array<Row> => {
  const used = new Set<string>();
  return rows.map((row) => {
    if (!used.has(row.key)) {
      used.add(row.key);
      return row;
    }
    const key = `m${row.index ?? 0}`;
    used.add(key);
    return { ...row, key };
  });
};
