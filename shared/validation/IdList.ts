import * as v from 'valibot';

export const IdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

// A set of ids (the roles, rules, runbooks or projects an agent uses): stored and returned as one
// canonical list (unique, ascending), so the same set is always the same value. The ids must be
// the caller's own; the module checks that against the database.
export const IdListSchema = v.pipe(
  v.array(IdSchema),
  v.maxLength(500),
  v.transform((ids) => [...new Set(ids)].sort((a, b) => a - b)),
);

// True when the two lists share a value; the schemas that forbid one id on both sides of a pair
// (attached and excluded, added and removed) share this check.
export const overlaps = (a: ReadonlyArray<unknown>, b: ReadonlyArray<unknown>): boolean =>
  a.some((value) => b.includes(value));
