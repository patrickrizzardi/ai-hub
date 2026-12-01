import { mergeLines } from './lineMerge';
import type { TextHunk } from './lineMerge';

/*
 * A three-way merge of a library item's fields: the item as it was (`base`) and two sides that each
 * changed it (`ours`, `theirs`). Pure, so the hub merges a pending Library change request with
 * another request or with the item it changed under (server/modules/library/changeFold.ts) and the
 * Inbox can show what clashed.
 *
 * Each field is one of three kinds (FieldKind):
 *  - scalar: one side changed it, take that side; both changed it to the same value, take it; both
 *    changed it differently is a clash. Compared as whole values (a rule's trigger included).
 *  - text: a multi-line text, merged line by line like diff3. Changes to different lines both
 *    stand; overlapping or touching changes that differ are a clash.
 *  - set: a list whose order means nothing (ids, tool names). One side changed it: that side as
 *    it is. Both changed it: the base's members neither side removed, then each side's additions.
 *    A set never clashes: a member is removed or added by a side, never both.
 *
 * On a clash the merged value keeps the `ours` side (for a text, the `ours` lines of the clashing
 * hunk), so a caller that must have a value always has one and decides who wins by which side it
 * passes as `ours`. `base` null is a create: every field is empty (text '', set []) or unset.
 */

export type { TextHunk } from './lineMerge';

export type FieldKind = 'scalar' | 'text' | 'set';

export interface Clash {
  field: string;
  kind: FieldKind;
  ours: unknown;
  theirs: unknown;
  // a text's clashing hunks; empty for a scalar
  hunks: Array<TextHunk>;
}

export interface Merged<T> {
  result: T;
  clashes: Array<Clash>;
}

export const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) => key in b && sameValue(Reflect.get(a, key) as unknown, Reflect.get(b, key) as unknown),
  );
};

const setMembers = (value: unknown): Array<unknown> => (Array.isArray(value) ? value : []);

const mergeSets = (base: unknown, ours: unknown, theirs: unknown): Array<unknown> => {
  const baseMembers = setMembers(base);
  const keptByOurs = new Set(setMembers(ours));
  const keptByTheirs = new Set(setMembers(theirs));
  const baseSet = new Set(baseMembers);
  const kept = baseMembers.filter((member) => keptByOurs.has(member) && keptByTheirs.has(member));
  const added = [...setMembers(ours), ...setMembers(theirs)].filter(
    (member) => !baseSet.has(member),
  );
  return [...new Set([...kept, ...added])];
};

const emptyOf = (kind: FieldKind): unknown => {
  if (kind === 'text') return '';
  return kind === 'set' ? [] : undefined;
};

interface FieldSides {
  field: string;
  kind: FieldKind;
  base: unknown;
  ours: unknown;
  theirs: unknown;
}

const mergeText = ({
  field,
  kind,
  base,
  ours,
  theirs,
}: FieldSides): { value: unknown; clash: Clash | null } => {
  const merged = mergeLines(
    (base as string).split('\n'),
    (ours as string).split('\n'),
    (theirs as string).split('\n'),
  );
  return {
    value: merged.lines.join('\n'),
    clash:
      merged.clashes.length === 0 ? null : { field, kind, ours, theirs, hunks: merged.clashes },
  };
};

/*
 * One field's merge: the merged value and whether it clashed (with its hunks for a text). O(lines^2)
 * time and memory for a text both sides changed, O(members) for a set, O(1) for a scalar.
 */
export const mergeField = (sides: FieldSides): { value: unknown; clash: Clash | null } => {
  const { field, kind, base, ours, theirs } = sides;
  if (sameValue(ours, base)) return { value: theirs, clash: null };
  if (sameValue(theirs, base) || sameValue(ours, theirs)) return { value: ours, clash: null };
  if (kind === 'set') return { value: mergeSets(base, ours, theirs), clash: null };
  if (kind === 'text' && [base, ours, theirs].every((text) => typeof text === 'string')) {
    return mergeText(sides);
  }
  return { value: ours, clash: { field, kind, ours, theirs, hunks: [] } };
};

/*
 * The merge of whole items over the fields `kinds` names, in its order. A field the kinds do not
 * name is carried from `ours`. O(sum of the fields' merges).
 */
export const mergeFields = <T extends object>(
  kinds: Readonly<Record<string, FieldKind>>,
  base: T | null,
  ours: T,
  theirs: T,
): Merged<T> => {
  const result: Record<string, unknown> = { ...(ours as Record<string, unknown>) };
  const clashes: Array<Clash> = [];
  for (const [field, kind] of Object.entries(kinds)) {
    const baseValue = base === null ? emptyOf(kind) : (Reflect.get(base, field) as unknown);
    const merged = mergeField({
      field,
      kind,
      base: baseValue,
      ours: Reflect.get(ours, field),
      theirs: Reflect.get(theirs, field),
    });
    if (merged.value !== undefined || field in result) result[field] = merged.value;
    if (merged.clash !== null) clashes.push(merged.clash);
  }
  return { result: result as T, clashes };
};
