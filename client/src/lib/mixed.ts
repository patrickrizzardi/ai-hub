/**
 * "mixed: opus ×2, sonnet ×1" for values that differ across a selection, most common first (ties
 * alphabetical); null when every item has the same value.
 */
export const mixedLabel = (values: ReadonlyArray<string>): string | null => {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  if (counts.size < 2) {
    return null;
  }
  const parts = [...counts.entries()]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
    .map(([value, count]) => `${value} ×${count}`);
  return `mixed: ${parts.join(', ')}`;
};
