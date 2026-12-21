import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { mergeFields, sameValue } from '../../../shared/utils/threeWayMerge';
import type { Clash } from '../../../shared/utils/threeWayMerge';
import { applyChartEdits, editSentence } from '../../../shared/utils/orgEdits';
import { OrgEditsSchema } from '../../../shared/validation/Org';
import type { OrgEdit } from '../../../shared/validation/Org';
import { ORG_CHART_NAME, OrgChartFieldsSchema } from '../../../shared/validation/LibraryChange';
import type {
  LibraryChangeFields,
  LibraryChangeKind,
  LibraryChangeOperation,
  OrgProposedFields,
} from '../../../shared/validation/LibraryChange';
import { issuesText } from '../validation/issueText';
import type { AuthorEntry, StoredAuthor } from './changeAuthors';
import { agentNames, conflict, specs, unchangedSince } from './changeKinds';
import { LibraryError } from './errors';

/*
 * How a Library change request is merged with what happened to its item or to the item's other
 * requests (shared/utils/threeWayMerge.ts holds the merge, changeKinds.ts which field is which kind
 * of value). Two uses, both pure of any write: the callers (changes.ts) store the results.
 *
 *  - rebaseOnto: the request's changes (its `base` to its `proposed`) reapplied onto the item as it
 *    is now, at approval time or before a proposal folds into the card. Changes the item now has
 *    keep their place; a field or line both the item and the request changed differently is a clash,
 *    which says what clashed and gives `kept`, the request with its clashing part dropped (the item's
 *    side kept), which is what an author's redo is written on top of.
 *  - foldProposal: a new proposal for an item that already has a pending request, merged into it.
 *  - rebuildAround: a new proposal from the same job as some of the pending request's authors, which
 *    replaces what those wrote: the request is made again from the proposal plus what the other
 *    authors proposed, each on its own (the entry kept with its author row, changeAuthors.ts).
 *
 * The org chart is merged by replaying its edits (shared/utils/orgEdits.ts) over the chart as it is
 * now, not field by field: a fold appends the new edits after the pending ones (an edit the card
 * already holds is skipped), and a refused edit is the clash. Kinds with no `fields` (a git action,
 * an SSH access request, a toolchain request) are never merged.
 */

export const isFoldable = (kind: LibraryChangeKind): boolean =>
  kind === 'org' || specs[kind].fields !== undefined;

// A refusal's words, for a thrown error the owner or an agent can act on; null for anything else.
export const errorText = (error: unknown): string | null => {
  if (error instanceof LibraryError) return error.message;
  return error instanceof v.ValiError ? issuesText(error.issues) : null;
};

const EXCERPT_MAX = 300;

const excerpt = (value: unknown): string => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const shown = text.length > EXCERPT_MAX ? `${text.slice(0, EXCERPT_MAX)}...` : text;
  return JSON.stringify(shown);
};

// One line per clash, the two sides named by `ours` and `theirs`.
const clashLines = (
  clashes: ReadonlyArray<Clash>,
  labels: { ours: string; theirs: string },
): Array<string> =>
  clashes.flatMap((clash) =>
    clash.hunks.length === 0
      ? [
          `${clash.field}: ${labels.ours} ${excerpt(clash.ours)}, ${labels.theirs} ${excerpt(clash.theirs)}`,
        ]
      : clash.hunks.map(
          ({ baseLine, ours, theirs }) =>
            `${clash.field}, around line ${baseLine}: ${labels.ours} ${excerpt(ours)}, ${labels.theirs} ${excerpt(theirs)}`,
        ),
  );

export type Rebased =
  | { clash: null; proposed: LibraryChangeFields }
  // kept: the request with the clashing part dropped, null when nothing of it can be kept (an org
  // request none of whose edits still apply)
  | { clash: string; kept: LibraryChangeFields | null };

interface Reapplied {
  userId: number;
  kind: LibraryChangeKind;
  operation: LibraryChangeOperation;
  targetId: number | null;
  transaction: Transaction;
}

// The fields as the item's own save would store them and the user owns them, or the refusal's words.
const checked = async (
  { userId, kind, operation, targetId, transaction }: Reapplied,
  fields: unknown,
): Promise<{ fields: LibraryChangeFields } | { refusal: string }> => {
  const spec = specs[kind];
  try {
    const validated = spec.validate(operation, fields);
    await spec.owned(userId, targetId, validated, transaction);
    if (await spec.nameTaken(userId, validated.name, targetId, transaction)) {
      return { refusal: `You already have another ${kind} named ${validated.name}.` };
    }
    return { fields: validated };
  } catch (error) {
    const text = errorText(error);
    if (text === null) throw error;
    return { refusal: text };
  }
};

// The org edits over the chart as it is now: the chart after them, or the first refusal.
export const replayOrg = async (
  { userId, transaction }: Reapplied,
  chart: LibraryChangeFields,
  edits: ReadonlyArray<OrgEdit>,
): Promise<
  { proposed: OrgProposedFields } | { refusal: string; kept: OrgProposedFields | null }
> => {
  const names = await agentNames(userId, transaction);
  const shape = v.parse(OrgChartFieldsSchema, chart);
  const result = applyChartEdits(shape, edits, names);
  if (!('refusal' in result)) {
    return { proposed: { name: ORG_CHART_NAME, ...result.shape, edits: [...edits] } };
  }
  // keep the edits that still apply one by one, so a redo starts from them
  let running = shape;
  const applied: Array<OrgEdit> = [];
  for (const edit of edits) {
    const step = applyChartEdits(running, [edit], names);
    if ('shape' in step) {
      running = { ...running, ...step.shape };
      applied.push(edit);
    }
  }
  return {
    refusal: result.refusal,
    kept: applied.length === 0 ? null : { ...running, edits: applied },
  };
};

/*
 * The request's changes reapplied onto `current`, the item now (never null: a gone item is the
 * caller's to judge). Unchanged since the request's base: the request itself. O(fields merged) for a
 * library item; an org request replays its edits, O(edits * chart).
 */
export const rebaseOnto = async (
  context: Reapplied,
  request: { base: LibraryChangeFields | null; proposed: LibraryChangeFields },
  current: LibraryChangeFields,
): Promise<Rebased> => {
  if (request.base !== null && unchangedSince(current, request.base)) {
    return { clash: null, proposed: request.proposed };
  }
  if (context.kind === 'org') {
    const replayed = await replayOrg(
      context,
      current,
      (request.proposed as OrgProposedFields).edits,
    );
    return 'proposed' in replayed
      ? { clash: null, proposed: replayed.proposed }
      : { clash: replayed.refusal, kept: replayed.kept };
  }
  const { fields } = specs[context.kind];
  if (fields === undefined) return { clash: null, proposed: request.proposed };
  const merged = mergeFields(fields, request.base, current, request.proposed);
  if (merged.clashes.length > 0) {
    return {
      clash: `The ${context.kind} changed since this change was written, and these clash with it:\n${clashLines(
        merged.clashes,
        { ours: 'now', theirs: 'this change sets' },
      ).join('\n')}`,
      kept: merged.result,
    };
  }
  const result = await checked(context, merged.result);
  if ('refusal' in result) return { clash: result.refusal, kept: merged.result };
  return { clash: null, proposed: result.fields };
};

// The names of the fields a tool's `given` sets (a rule's globs set its trigger).
export const givenFields = (given: Record<string, unknown>): Set<string> => {
  const names = new Set(
    Object.entries(given)
      .filter(([, value]) => value !== undefined)
      .map(([name]) => name),
  );
  if (names.delete('globs')) names.add('trigger');
  return names;
};

export type Folded =
  | { proposed: LibraryChangeFields }
  // the proposal clashes with the card; nothing is stored. `text` is what the agent reads
  | { clash: string }
  // the card itself no longer applies to the item: it goes back to its authors, the proposal is refused
  | { cardClash: string };

export interface PendingCard {
  id: number;
  base: LibraryChangeFields | null;
  proposed: LibraryChangeFields;
  // set while the card is being redone by its authors
  returned: boolean;
  // the names of its authors, for the words
  authorNames: ReadonlyArray<string>;
  name: string;
}

const proposeClashText = (
  card: PendingCard,
  kind: LibraryChangeKind,
  lines: ReadonlyArray<string>,
): string =>
  [
    `Change ${card.id} (${kind} "${card.name}", written by ${card.authorNames.join(', ') || 'another agent'}) is waiting for the owner and already holds a different value for what you write:`,
    ...lines,
    `Nothing was changed. To redo your write on top of change ${card.id}, call again with onPending ${card.id} and every field you want it to have: your fields replace its values and the rest of it stays. Or change your fields to agree with it.`,
  ].join('\n');

const orgClashText = (card: PendingCard, refusal: string): string => {
  const held = ((card.proposed as OrgProposedFields).edits as ReadonlyArray<OrgEdit>)
    .map((edit, index) => `${index + 1}. ${editSentence(edit, (id) => `agent ${id}`, 'the owner')}`)
    .join('\n');
  return [
    `Change ${card.id} (the org chart, written by ${card.authorNames.join(', ') || 'another agent'}) is waiting for the owner. Your edits apply after the ones it already holds, and one is refused: ${refusal}`,
    `The edits it holds:\n${held}`,
    'Nothing was changed. Write your edits again so they work after those.',
  ].join('\n');
};

/*
 * A new proposal folded into the item's pending request `card`, over `current` (the item now; null
 * for a create). First the card is reapplied onto the item as it is now; one that no longer applies
 * is sent back to its authors (cardClash) unless it already is, when only an author may write to it
 * and the new proposal goes on top of what is left of it. Then, for a library item, the proposal's
 * fields over the item are merged with the card's (clashing fields refuse it); with `overwrite` (the
 * agent named the card in `onPending`, or wrote all of it itself) or on a card being redone, the given
 * fields are written over the card's version instead and always win.
 * For the org chart the given edits are appended after the card's. O(fields merged) or O(edits * chart).
 */
export const foldProposal = async (
  context: Reapplied & { current: LibraryChangeFields | null; card: PendingCard },
  given: Record<string, unknown>,
  overwrite: boolean,
): Promise<Folded> => {
  const { kind, operation, current, card, userId, transaction } = context;
  const spec = specs[kind];
  let existing: LibraryChangeFields | null = card.proposed;
  if (operation === 'update' && current !== null) {
    const rebased = await rebaseOnto(context, card, current);
    if (rebased.clash === null) existing = rebased.proposed;
    else if (card.returned) existing = rebased.kept;
    else return { cardClash: rebased.clash };
  }
  if (kind === 'org') {
    if (current === null) throw new LibraryError('The org chart could not be read.', 'notFound');
    const held = existing === null ? [] : (existing as OrgProposedFields).edits;
    const givenEdits = v.parse(OrgEditsSchema, given['edits']);
    const added = givenEdits.filter((edit) => !held.some((own) => sameValue(own, edit)));
    const replayed = await replayOrg(context, current, [...held, ...added]);
    if ('refusal' in replayed) return { clash: orgClashText(card, replayed.refusal) };
    return { proposed: spec.validate(operation, replayed.proposed) };
  }
  const ctx = { userId, transaction };
  if (existing === null) return { cardClash: 'Nothing of the change can be kept.' };
  if (overwrite || card.returned) {
    return { proposed: spec.validate(operation, await spec.merge(existing, given, ctx)) };
  }
  const fresh = spec.validate(operation, await spec.merge(current, given, ctx));
  const own = givenFields(given);
  // a create has no item to read the fields left out from: they stay what the card has
  const theirs =
    current === null
      ? Object.fromEntries(
          Object.keys(fresh).map((field) => [
            field,
            own.has(field) ? Reflect.get(fresh, field) : Reflect.get(existing, field),
          ]),
        )
      : fresh;
  const { fields } = spec;
  if (fields === undefined) return { cardClash: 'This kind is not merged.' };
  const merged = mergeFields(fields, current, existing, theirs as LibraryChangeFields);
  if (merged.clashes.length > 0) {
    const pending = merged.clashes.map(
      ({ field }) => `  ${field}: ${JSON.stringify(Reflect.get(existing, field))}`,
    );
    return {
      clash: proposeClashText(card, kind, [
        ...clashLines(merged.clashes, { ours: 'it has', theirs: 'you write' }),
        'Its version of those fields, whole:',
        ...pending,
      ]),
    };
  }
  return { proposed: spec.validate(operation, merged.result) };
};

export type ApprovalOutcome =
  // what applying does: `proposed` onto the item, which was `base` just before (null for a create);
  // `rebased` says the request was reapplied onto an item that had changed since it was written
  | { proposed: LibraryChangeFields; base: LibraryChangeFields | null; rebased: boolean }
  // it cannot be applied; `redoable` is false when no author can fix it (the item is gone)
  | { clash: string; redoable: boolean };

/*
 * Whether an approval of a request of a folded kind can apply it now, over `current` (the item now,
 * null for a create or a gone item): the request reapplied onto the item (rebaseOnto), or the clash
 * that sends the card back to its authors. A delete applies while the item exists; an update of an
 * item that is gone, and a delete of one, cannot be redone by anyone; a name another item has now
 * can. O(fields merged) or O(edits * chart), plus one name query.
 */
export const reapplyForApproval = async (
  context: Reapplied,
  change: { base: LibraryChangeFields | null; proposed: LibraryChangeFields },
  current: LibraryChangeFields | null,
): Promise<ApprovalOutcome> => {
  const { kind, operation, targetId, userId, transaction } = context;
  if (operation === 'delete') {
    return current === null
      ? { clash: `The ${kind} is gone already.`, redoable: false }
      : { proposed: change.proposed, base: change.base, rebased: false };
  }
  let { proposed } = change;
  let rebased = false;
  if (operation === 'update') {
    if (current === null) {
      return { clash: `The ${kind} it changes no longer exists.`, redoable: false };
    }
    const result = await rebaseOnto(context, change, current);
    if (result.clash !== null) return { clash: result.clash, redoable: true };
    rebased = change.base === null || !unchangedSince(current, change.base);
    ({ proposed } = result);
  }
  if (await specs[kind].nameTaken(userId, proposed.name, targetId, transaction)) {
    return { clash: `You already have another ${kind} named ${proposed.name}.`, redoable: true };
  }
  return {
    proposed,
    base: rebased ? current : change.base,
    rebased,
  };
};

// What `fields`, given by one author, proposed on its own: the item as it read it, the item with
// only those fields applied. An org chart's entry holds only the edits it gave (they may depend on
// the card's other edits, so they are not replayed alone).
export const entryOf = (
  kind: LibraryChangeKind,
  base: LibraryChangeFields | null,
  fresh: LibraryChangeFields | null,
  given: Record<string, unknown>,
): AuthorEntry => {
  if (kind === 'org') {
    if (base === null) throw new LibraryError('The org chart could not be read.', 'notFound');
    const edits = v.parse(OrgEditsSchema, given['edits']);
    const entry: OrgProposedFields = {
      ...v.parse(OrgChartFieldsSchema, base),
      name: ORG_CHART_NAME,
      edits,
    };
    return { base, proposed: entry, given: null };
  }
  if (fresh === null) throw new Error('A proposal for a kind that merges has its fields applied.');
  return { base, proposed: fresh, given: [...givenFields(given)] };
};

// The entry's fields as it proposed them: with a create, only what it set (the rest is the default
// of the entry's own read of an item that did not exist, not a choice).
const proposedBy = (entry: AuthorEntry, into: LibraryChangeFields): LibraryChangeFields => {
  if (entry.given === null || entry.base !== null) return entry.proposed;
  const set = new Set(entry.given);
  return Object.fromEntries(
    Object.keys(entry.proposed).map((field) => [
      field,
      set.has(field) ? Reflect.get(entry.proposed, field) : Reflect.get(into, field),
    ]),
  ) as unknown as LibraryChangeFields;
};

export interface OwnContribution {
  id: number;
  proposed: LibraryChangeFields;
}

export const ownContribution = async (
  context: {
    userId: number;
    kind: LibraryChangeKind;
    targetId: number | null;
    transaction: Transaction;
  },
  {
    card,
    authors,
    sameJob,
  }: {
    card: { id: number; proposed: LibraryChangeFields };
    authors: ReadonlyArray<StoredAuthor>;
    sameJob: ReadonlySet<number>;
  },
  base: LibraryChangeFields,
): Promise<OwnContribution> => {
  const latest = [...sameJob].toSorted((first, second) => first - second).at(-1);
  const entry = latest === undefined ? null : (authors[latest]?.entry ?? null);
  if (entry === null || entry.base === null) return { id: card.id, proposed: card.proposed };
  const rebased = await rebaseOnto(
    { ...context, operation: 'update' },
    { base: entry.base, proposed: entry.proposed },
    base,
  );
  if (rebased.clash !== null) {
    throw conflict(
      `Your waiting change ${card.id} no longer applies to the ${context.kind} as it is now, so edits cannot go on top of it: ${rebased.clash}\nNothing was filed. Give the whole text instead.`,
    );
  }
  return { id: card.id, proposed: rebased.proposed };
};

export type Rebuilt = { proposed: LibraryChangeFields } | { cardClash: string };

/*
 * The request made again around a new proposal that replaces some of its authors' contributions:
 * the proposal as written (`fresh`, the item with its fields applied; for the org chart `given`, its
 * edits) with each remaining author's contribution merged back in on top, oldest first, each by the
 * same three-way merge as a rebase onto a changed item (its own `base` against the result so far).
 * A contribution that no longer merges is a cardClash and nothing is stored: the request goes back
 * to its authors, never guessed. With no remaining author this is `fresh` itself. O(authors * fields
 * merged), or O(edits * chart) for the org chart.
 */
export const rebuildAround = async (
  context: Reapplied & { current: LibraryChangeFields | null },
  proposal: { fresh: LibraryChangeFields | null; given: Record<string, unknown> },
  remaining: ReadonlyArray<StoredAuthor>,
): Promise<Rebuilt> => {
  const { kind, current } = context;
  const entries = remaining.map(({ entry }) => entry);
  if (entries.some((entry) => entry === null)) {
    return { cardClash: 'A contribution to the change left nothing to make it again from.' };
  }
  const kept = entries.filter((entry): entry is AuthorEntry => entry !== null);
  if (kind === 'org') {
    if (current === null) throw new LibraryError('The org chart could not be read.', 'notFound');
    const own = v.parse(OrgEditsSchema, proposal.given['edits']);
    const edits = [...own];
    for (const { proposed } of kept) {
      for (const edit of (proposed as OrgProposedFields).edits) {
        if (!edits.some((held) => sameValue(held, edit))) edits.push(edit);
      }
    }
    const replayed = await replayOrg(context, current, edits);
    if ('refusal' in replayed) return { cardClash: replayed.refusal };
    return { proposed: specs[kind].validate(context.operation, replayed.proposed) };
  }
  let { fresh: result } = proposal;
  if (result === null) throw new Error('A proposal for a kind that merges has its fields applied.');
  for (const entry of kept) {
    const rebased = await rebaseOnto(
      context,
      { base: entry.base, proposed: proposedBy(entry, result) },
      result,
    );
    if (rebased.clash !== null) return { cardClash: rebased.clash };
    result = rebased.proposed;
  }
  return { proposed: result };
};
