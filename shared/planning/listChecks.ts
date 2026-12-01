// How many of `names` the object gives (is not undefined).
export const given = (fields: Record<string, unknown>, names: ReadonlyArray<string>): number =>
  names.filter((name) => fields[name] !== undefined).length;

// The first value named twice, or null.
export const duplicate = (values: ReadonlyArray<string | number>): string | number | null => {
  const seen = new Set<string | number>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return null;
};
