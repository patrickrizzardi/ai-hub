export function upsertRow<Row extends { id: number }>(
  list: ReadonlyArray<Row>,
  row: Row,
): Array<Row>;
export function upsertRow<Row extends { id: number }>(
  list: ReadonlyArray<Row> | undefined,
  row: Row,
): Array<Row> | undefined;
export function upsertRow<Row extends { id: number }>(
  list: ReadonlyArray<Row> | undefined,
  row: Row,
): Array<Row> | undefined {
  if (list === undefined) {
    return undefined;
  }
  return list.some((item) => item.id === row.id)
    ? list.map((item) => (item.id === row.id ? row : item))
    : [...list, row];
}
