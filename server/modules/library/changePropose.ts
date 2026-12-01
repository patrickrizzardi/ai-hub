import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import LibraryChange from '../../database/models/LibraryChange';
import { LibraryChangeReasonSchema } from '../../../shared/validation/LibraryChange';
import type {
  LibraryChangeEntry,
  LibraryChangeFields,
  LibraryChangeKind,
  LibraryChangeOperation,
  LibraryChangeProposal,
  LibraryDeleteProposal,
} from '../../../shared/validation/LibraryChange';
import {
  addAuthor,
  authorNames,
  clearAsked,
  countPendingAuthored,
  isAuthor,
  storedAuthorsOf,
} from './changeAuthors';
import type { AuthorEntry, StoredAuthor } from './changeAuthors';
import { entryOf, foldProposal, givenFields, isFoldable, rebuildAround } from './changeFold';
import type { PendingCard } from './changeFold';
import { changedFieldsOf, conflict, specs } from './changeKinds';
import { findEntry, publishChange } from './changeRead';
import { cardReplaced } from './cardReplaced';
import type { CardReplacedNotice } from './cardReplaced';
import { cardReturned } from './cardReturned';
import { LibraryError } from './errors';
import { publishRowUpdated } from './rowUpdated';
import { sameJobAuthors } from './sameJob';

/*
 * Proposing a Library change or a delete: a new request, a fold into the item's pending request, or
 * a replacement of it (changes.ts has the whole story; changeFold.ts the merge). A proposal for an
 * item that has a pending request is the same job as one of its authors (sameJob.ts: the same agent,
 * a hand-off lineage, a dispatcher and its dispatched, or siblings) or it is not. The same job
 * revises: its proposal becomes a new request and the old is replaced, the other authors' edits made
 * again on top of it (changeFold.ts rebuildAround). An unrelated job folds into the request, as
 * before. Either way the item never has two pending requests. proposeChange and proposeDelete are
 * called by the hub op bound to the proposing session (sessions/hubLibraryWrite.ts) and by the hub's
 * own proposals (git actions, SSH access and toolchain requests, which are never folded).
 */

export const MAX_PENDING_PER_AGENT = 25;

// The proposing session and its agent, both the user's, fixed by the hub op from the run; both null
// for a request the hub files itself (rulesSync/publish.ts): no one is told, and no agent cap applies.
export interface Proposer {
  userId: number;
  agentId: number | null;
  sessionId: string | null;
}

// The hub's own proposal runs under a project's lock while an approval holds its request's row and
// waits for that lock: unbounded, they would wait on each other. It gives up after 3 s instead.
const HUB_PROPOSAL_LOCK_WAIT_MS = 3000;
/*
 * Holds the proposer's row (the user's, for the hub's) so its proposals, replacements and cap run in
 * turn. For an agent that proposes to a folded kind, call it after the item's card is locked
 * (agentAfterCard): an approval holds the card's row and then writes the item, which can be the
 * agent's own row (its definition, the org chart), so the other order deadlocks.
 */
export const holdProposer = async (proposer: Proposer, transaction: Transaction): Promise<void> => {
  if (proposer.agentId === null) {
    await sequelize.query(`SET LOCAL lock_timeout = ${HUB_PROPOSAL_LOCK_WAIT_MS}`, { transaction });
    await sequelize.query(`SELECT "id" FROM "users" WHERE "id" = :userId FOR NO KEY UPDATE`, {
      replacements: { userId: proposer.userId },
      type: QueryTypes.SELECT,
      transaction,
    });
    return;
  }
  const held = await sequelize.query(
    `SELECT "id" FROM "agents" WHERE "id" = :agentId AND "userId" = :userId FOR NO KEY UPDATE`,
    {
      replacements: { agentId: proposer.agentId, userId: proposer.userId },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  if (held.length === 0) throw new LibraryError('Your agent no longer exists', 'notFound');
};

/*
 * The proposing agent's pending requests the new one replaces, for a kind that is not folded (a git
 * action, an SSH access request, a toolchain request): those of the same operation for the same
 * item, by kind and the name it asks for for a create (every pending one of the kind with a null
 * name). Another agent's are never among them. Read under the agent's lock (holdProposer).
 */
const predecessorsOf = async (
  proposer: Proposer,
  proposal: {
    kind: LibraryChangeKind;
    operation: LibraryChangeOperation;
    targetId: number | null;
    // null: every pending create of the kind, whatever it asks for
    name: string | null;
  },
  transaction: Transaction,
): Promise<Array<number>> =>
  (
    await sequelize.query<{ id: number }>(
      `SELECT "id" FROM "libraryChanges"
       WHERE "userId" = :userId AND "proposerAgentId" IS NOT DISTINCT FROM :agentId::bigint
         AND "status" = 'pending'
         AND "kind" = :kind AND "operation" = :operation AND (CASE WHEN :targetId::bigint IS NOT NULL
           THEN "targetId" = :targetId::bigint
           WHEN :name::text IS NULL THEN true
           ELSE "proposed"->>'name' = :name END)
       ORDER BY "id"`,
      {
        replacements: {
          userId: proposer.userId,
          agentId: proposer.agentId,
          kind: proposal.kind,
          operation: proposal.operation,
          targetId: proposal.targetId,
          name: proposal.name,
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    )
  ).map(({ id }) => id);

// Whether the proposer's row is held after the item's card, not before (see holdProposer).
const agentAfterCard = (proposer: Proposer, foldable: boolean): boolean =>
  foldable && proposer.agentId !== null;

// Refuses past the cap on the pending requests the agent wrote to; the ones this proposal replaces
// do not count, so proposing again for an item never runs into it.
const checkCap = async (
  proposer: Proposer,
  replacing: number,
  transaction: Transaction,
): Promise<void> => {
  if (proposer.agentId === null) return;
  const pending =
    (await countPendingAuthored(proposer.userId, proposer.agentId, transaction)) - replacing;
  if (pending >= MAX_PENDING_PER_AGENT) {
    throw conflict(
      `You already have ${pending} changes waiting for the owner's decision, the most one agent may have. Wait for the owner to decide on them before you propose more.`,
    );
  }
};

/*
 * The new request, or the card the proposal was folded into (foldedInto, with the names of every
 * agent that wrote to it), and the earlier request of the same agent's it replaced, if any (only a
 * kind that is not folded replaces).
 */
export interface Proposed {
  entry: LibraryChangeEntry;
  replaced: Array<number>;
  foldedInto: number | null;
  authors: Array<string>;
}

// A proposal refused because the pending card no longer applies to its item: the card was marked
// (clash) and stays pending, and its authors are to be asked to redo it by the caller (sessions/
// hubLibraryWrite.ts), which tells their sessions. A conflict to the agent that proposed.
export class CardReturnedError extends LibraryError {
  override readonly name = 'CardReturnedError';
  readonly changeId: number;

  constructor(message: string, changeId: number) {
    super(message, 'conflict');
    this.changeId = changeId;
  }
}

/*
 * Marks the pending card as that cannot be approved and to be redone by its authors (nobody is asked yet:
 * that is the sessions module's, after the commit). O(1).
 */
export const markClash = async (
  userId: number,
  id: number,
  clash: { text: string; redoable: boolean },
  transaction: Transaction,
): Promise<void> => {
  await LibraryChange.update(
    { clash: { ...clash, since: new Date().toISOString() } },
    { where: { id, userId, status: 'pending' }, transaction },
  );
  await clearAsked(userId, id, transaction);
};

/*
 * Marks the earlier requests replaced by the new one, only those still waiting: one approved or
 * rejected meanwhile keeps its decision. Answers the ids it actually replaced, so the caller never
 * says it replaced a request it did not.
 */
const replacePending = async (
  userId: number,
  predecessors: Array<number>,
  by: number,
  transaction: Transaction,
): Promise<Array<number>> => {
  if (predecessors.length === 0) return [];
  const [, rows] = await LibraryChange.update(
    { status: 'replaced', decidedAt: new Date(), replacedById: by, inChat: false },
    { where: { id: predecessors, userId, status: 'pending' }, transaction, returning: true },
  );
  return rows.map(({ id }) => id).toSorted((a, b) => a - b);
};

interface ItemOf {
  userId: number;
  kind: LibraryChangeKind;
  operation: LibraryChangeOperation;
  targetId: number | null;
}

/*
 * One proposal at a time per item, whoever proposes: without it two agents that find no card for an
 * item would each make one. The key is the user's, the kind, the operation and the item (a create
 * has no item yet, so all creates of a kind take turns). Held until the transaction ends.
 */
const lockItem = async (
  { userId, kind, operation, targetId }: ItemOf,
  transaction: Transaction,
): Promise<void> => {
  await sequelize.query(`SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))`, {
    replacements: { key: `libraryChange:${userId}:${kind}:${operation}:${targetId ?? 'new'}` },
    type: QueryTypes.SELECT,
    transaction,
  });
};

/*
 * The pending card for the item, locked: by kind, operation and targetId for an update or a delete,
 * by kind and the name it asks for for a create; null when there is none. The oldest when an older
 * version of the hub left several. A card that waits only in a chat is never one (only an SSH
 * access request does, and it is not folded).
 */
const pendingCardOf = async (
  userId: number,
  item: {
    kind: LibraryChangeKind;
    operation: LibraryChangeOperation;
    targetId: number | null;
    name: string | null;
  },
  transaction: Transaction,
): Promise<LibraryChange | null> => {
  const [found] = await sequelize.query<{ id: number }>(
    `SELECT "id" FROM "libraryChanges"
     WHERE "userId" = :userId AND "status" = 'pending' AND "kind" = :kind
       AND "operation" = :operation AND NOT "inChat"
       AND (CASE WHEN :targetId::bigint IS NOT NULL THEN "targetId" = :targetId::bigint
            ELSE "proposed"->>'name' = :name END)
     ORDER BY "id" LIMIT 1 FOR UPDATE`,
    { replacements: { userId, ...item }, type: QueryTypes.SELECT, transaction },
  );
  return found === undefined
    ? null
    : LibraryChange.findOne({ where: { id: found.id, userId }, transaction });
};

// What the agent that proposed is told of a card being redone by others: only an author may write
// to it, so nothing of another's part is dropped without them.
const refuseNotAuthor = async (
  userId: number,
  card: LibraryChange,
  proposer: Proposer,
  transaction: Transaction,
): Promise<void> => {
  if (card.clash === null || (await isAuthor(userId, card.id, proposer.agentId, transaction))) {
    return;
  }
  const names = await authorNames(userId, card.id);
  throw conflict(
    `Change ${card.id} for this ${card.kind} was sent back to ${names.join(', ') || 'its authors'} to be redone and is being updated. Only they can write to it now; try again once it is back with the owner.`,
  );
};

/*
 * The proposer joins the card as an author, its reason and session now the latest, and the card's
 * fields are what the fold made of them. Under the cap only when this is a card the agent has not
 * written to yet.
 */
const writeToCard = async (
  { proposer, card, reason }: { proposer: Proposer; card: LibraryChange; reason: string },
  fields: {
    base: LibraryChangeFields | null;
    proposed: LibraryChangeFields;
    changedFields: Array<string>;
  } | null,
  entry: AuthorEntry | null,
  transaction: Transaction,
): Promise<void> => {
  const { userId } = proposer;
  if (!(await isAuthor(userId, card.id, proposer.agentId, transaction))) {
    await checkCap(proposer, 0, transaction);
  }
  await LibraryChange.update(
    {
      ...(fields ?? {}),
      reason,
      proposerAgentId: proposer.agentId,
      proposerSessionId: proposer.sessionId,
      clash: null,
    },
    { where: { id: card.id, userId }, transaction },
  );
  await clearAsked(userId, card.id, transaction);
  await addAuthor(
    userId,
    card.id,
    { agentId: proposer.agentId, sessionId: proposer.sessionId, reason, entry },
    transaction,
  );
};

// The transaction's outcome: a card written to or made, or a card sent back to its authors.
type Filed =
  | {
      id: number;
      replaced: Array<number>;
      foldedInto: number | null;
      // a request replaced by a revision: its authors are told after the commit
      told?: CardReplacedNotice;
    }
  | { returned: number; text: string };

const publishFiled = async (userId: number, filed: Filed): Promise<Proposed> => {
  if ('returned' in filed) {
    await publishChange(userId, filed.returned);
    await cardReturned(userId, filed.returned);
    throw new CardReturnedError(filed.text, filed.returned);
  }
  const entry = await findEntry(userId, filed.id);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'libraryChange', row: entry });
  for (const old of filed.replaced) await publishChange(userId, old);
  if (filed.told !== undefined) await cardReplaced(userId, filed.told);
  // read after the commit: the authors it names include the one this proposal just added
  const named = filed.foldedInto ?? (filed.told === undefined ? null : filed.id);
  const authors = named === null ? [] : await authorNames(userId, named);
  return { entry, replaced: filed.replaced, foldedInto: filed.foldedInto, authors };
};

interface NewCard {
  proposer: Proposer;
  kind: LibraryChangeKind;
  operation: LibraryChangeOperation;
  targetId: number | null;
  base: LibraryChangeFields | null;
  proposed: LibraryChangeFields;
  // the fields the proposal set, kept with the author's entry of a create
  given?: Record<string, unknown>;
  reason: string;
}

// A new request for an item that has no pending one (or of a kind that is not folded, which replaces
// the same agent's earlier one), checked as a proposal is.
const newCard = async (
  { proposer, kind, operation, targetId, base, proposed, given, reason }: NewCard,
  transaction: Transaction,
): Promise<Filed> => {
  const { userId } = proposer;
  const spec = specs[kind];
  await spec.owned(userId, targetId, proposed, transaction);
  if (await spec.nameTaken(userId, proposed.name, targetId, transaction)) {
    throw conflict(`name: you already have a ${kind} named ${proposed.name}`);
  }
  const changedFields = spec.changed?.(base, proposed) ?? changedFieldsOf(base, proposed);
  if (changedFields.length === 0) {
    throw conflict(`This changes nothing: the ${kind} already has these fields.`);
  }
  const predecessors = isFoldable(kind)
    ? []
    : await predecessorsOf(
        proposer,
        { kind, operation, targetId, name: spec.replacesAny === true ? null : proposed.name },
        transaction,
      );
  await checkCap(proposer, predecessors.length, transaction);
  const row = await LibraryChange.create(
    {
      userId,
      proposerSessionId: proposer.sessionId,
      proposerAgentId: proposer.agentId,
      kind,
      operation,
      targetId,
      base,
      proposed,
      changedFields,
      reason,
      inChat: spec.startsInChat?.(proposed) ?? false,
    },
    { transaction },
  );
  await addAuthor(
    userId,
    row.id,
    {
      agentId: proposer.agentId,
      sessionId: proposer.sessionId,
      reason,
      entry: isFoldable(kind)
        ? {
            base,
            proposed,
            given: operation === 'create' && given !== undefined ? [...givenFields(given)] : null,
          }
        : null,
    },
    transaction,
  );
  return {
    id: row.id,
    replaced: await replacePending(userId, predecessors, row.id, transaction),
    foldedInto: null,
  };
};

interface FoldInto {
  proposer: Proposer;
  proposal: LibraryChangeProposal;
  operation: LibraryChangeOperation;
  targetId: number | null;
  base: LibraryChangeFields | null;
  // the item with the proposal's fields applied, the proposal on its own (null for the org chart)
  fresh: LibraryChangeFields | null;
  card: LibraryChange;
  reason: string;
  transaction: Transaction;
}

// The proposal merged into the item's pending card (or the card sent back when it no longer applies).
const foldIntoCard = async ({
  proposer,
  proposal,
  operation,
  targetId,
  base,
  fresh,
  card,
  reason,
  transaction,
}: FoldInto): Promise<Filed> => {
  const { userId } = proposer;
  const spec = specs[proposal.kind];
  await refuseNotAuthor(userId, card, proposer, transaction);
  const folded = await foldProposal(
    {
      userId,
      transaction,
      kind: proposal.kind,
      operation,
      targetId,
      current: base,
      card: {
        id: card.id,
        base: card.base,
        proposed: card.proposed,
        returned: card.clash !== null,
        authorNames: await authorNames(userId, card.id),
        name: card.proposed.name,
      } satisfies PendingCard,
    },
    proposal.fields,
    proposal.onPending !== undefined,
  );
  if ('cardClash' in folded) {
    await markClash(userId, card.id, { text: folded.cardClash, redoable: true }, transaction);
    return {
      returned: card.id,
      text: `Change ${card.id} for this ${proposal.kind} is waiting for the owner, but it no longer applies to the ${proposal.kind} as it is now: ${folded.cardClash}\nIts authors are being asked to redo it. Nothing of yours was written; try again once it is back with the owner.`,
    };
  }
  if ('clash' in folded) throw conflict(folded.clash);
  const { proposed } = folded;
  await spec.owned(userId, targetId, proposed, transaction);
  if (await spec.nameTaken(userId, proposed.name, targetId, transaction)) {
    throw conflict(`name: you already have a ${proposal.kind} named ${proposed.name}`);
  }
  const changedFields = spec.changed?.(base, proposed) ?? changedFieldsOf(base, proposed);
  if (changedFields.length === 0) {
    throw conflict(
      `With this, change ${card.id} would change nothing: the ${proposal.kind} already has these fields. To take back what it asks, withdraw it if it is only yours.`,
    );
  }
  // on top of the card (onPending), the entry is the whole result; otherwise the proposal on its own
  const entry =
    proposal.onPending === undefined
      ? entryOf(proposal.kind, base, fresh, proposal.fields)
      : { base, proposed, given: null };
  await writeToCard(
    { proposer, card, reason },
    { base, proposed, changedFields },
    entry,
    transaction,
  );
  return { id: card.id, replaced: [], foldedInto: card.id };
};

interface ReplaceCard {
  proposer: Proposer;
  proposal: LibraryChangeProposal;
  operation: LibraryChangeOperation;
  targetId: number | null;
  base: LibraryChangeFields | null;
  fresh: LibraryChangeFields | null;
  card: LibraryChange;
  // every author row of the card, oldest first, and the positions of those that are the proposer's job
  authors: Array<StoredAuthor>;
  sameJob: ReadonlySet<number>;
  reason: string;
  transaction: Transaction;
}

/*
 * A revision: the proposal is from the same job as some of the card's authors, so it replaces what
 * they wrote. The card is made again as the proposal on the item as it is now plus every other
 * job's contribution merged back in (changeFold.ts rebuildAround), stored as a new request, with the
 * other jobs' author rows copied onto it; the old one becomes 'replaced', pointing at the new. One
 * that cannot be merged sends the old request back to its authors and refuses the proposal, as a
 * fold does. O(authors * fields merged).
 */
const replaceCard = async ({
  proposer,
  proposal,
  operation,
  targetId,
  base,
  fresh,
  card,
  authors,
  sameJob,
  reason,
  transaction,
}: ReplaceCard): Promise<Filed> => {
  const { userId } = proposer;
  const { kind } = proposal;
  const spec = specs[kind];
  const kept = authors.filter((_author, position) => !sameJob.has(position));
  const rebuilt = await rebuildAround(
    { userId, transaction, kind, operation, targetId, current: base },
    { fresh, given: proposal.fields },
    kept,
  );
  if ('cardClash' in rebuilt) {
    await markClash(userId, card.id, { text: rebuilt.cardClash, redoable: true }, transaction);
    return {
      returned: card.id,
      text: `Your change replaces what change ${card.id} for this ${kind} holds from you, but the edits other agents made to it do not merge with yours: ${rebuilt.cardClash}\nIts authors are being asked to redo it. Nothing of yours was written; try again once it is back with the owner.`,
    };
  }
  const { proposed } = rebuilt;
  await spec.owned(userId, targetId, proposed, transaction);
  if (await spec.nameTaken(userId, proposed.name, targetId, transaction)) {
    throw conflict(`name: you already have a ${kind} named ${proposed.name}`);
  }
  const changedFields = spec.changed?.(base, proposed) ?? changedFieldsOf(base, proposed);
  if (changedFields.length === 0) {
    throw conflict(`This changes nothing: the ${kind} already has these fields.`);
  }
  // the old card stops counting for the agent when it wrote to it; it is made new below
  const replacing = (await isAuthor(userId, card.id, proposer.agentId, transaction)) ? 1 : 0;
  await checkCap(proposer, replacing, transaction);
  const row = await LibraryChange.create(
    {
      userId,
      proposerSessionId: proposer.sessionId,
      proposerAgentId: proposer.agentId,
      kind,
      operation,
      targetId,
      base,
      proposed,
      changedFields,
      reason,
    },
    { transaction },
  );
  for (const { agentId, sessionId, reason: keptReason, entry, createdAt } of kept) {
    await addAuthor(
      userId,
      row.id,
      { agentId, sessionId, reason: keptReason, entry, createdAt },
      transaction,
    );
  }
  await addAuthor(
    userId,
    row.id,
    {
      agentId: proposer.agentId,
      sessionId: proposer.sessionId,
      reason,
      entry: entryOf(kind, base, fresh, proposal.fields),
    },
    transaction,
  );
  const replaced = await replacePending(userId, [card.id], row.id, transaction);
  const keptSessions = new Set(kept.map(({ sessionId }) => sessionId));
  const told = new Map<string, boolean>();
  for (const { sessionId } of authors) {
    if (sessionId === null || sessionId === proposer.sessionId) continue;
    told.set(sessionId, keptSessions.has(sessionId) || told.get(sessionId) === true);
  }
  return {
    id: row.id,
    replaced,
    foldedInto: null,
    told: {
      replacedId: card.id,
      byId: row.id,
      sessions: [...told].map(([sessionId, stays]) => ({ sessionId, kept: stays })),
    },
  };
};

export const proposeChange = async (
  proposer: Proposer,
  proposal: LibraryChangeProposal,
): Promise<Proposed> => {
  const { userId } = proposer;
  const reason = v.parse(LibraryChangeReasonSchema, proposal.reason);
  const spec = specs[proposal.kind];
  // the org chart is the user's one chart, so its id is the user's
  const targetId = proposal.kind === 'org' ? userId : proposal.targetId;
  const operation: LibraryChangeOperation = targetId === null ? 'create' : 'update';
  const foldable = isFoldable(proposal.kind);
  const filed = await sequelize.transaction(async (transaction): Promise<Filed> => {
    if (!agentAfterCard(proposer, foldable)) await holdProposer(proposer, transaction);
    if (foldable) {
      await lockItem({ userId, kind: proposal.kind, operation, targetId }, transaction);
    }
    const base =
      targetId === null ? null : await spec.current(userId, targetId, transaction, false);
    if (targetId !== null && base === null) {
      throw new LibraryError(`No such ${proposal.kind}: ${targetId}`, 'notFound');
    }
    const context = { userId, transaction };
    // an org request is judged over the card's edits when there is one, so it is read after
    let fresh: LibraryChangeFields | null =
      proposal.kind === 'org'
        ? null
        : spec.validate(operation, await spec.merge(base, proposal.fields, context));
    const card = foldable
      ? await pendingCardOf(
          userId,
          { kind: proposal.kind, operation, targetId, name: fresh?.name ?? null },
          transaction,
        )
      : null;
    if (agentAfterCard(proposer, foldable)) await holdProposer(proposer, transaction);
    if (proposal.onPending !== undefined && proposal.onPending !== card?.id) {
      throw conflict(
        `Change ${proposal.onPending} is not waiting for the owner for this ${proposal.kind}, so there is nothing to write on top of. Leave out onPending.`,
      );
    }
    if (card !== null) {
      // Naming the card in onPending asks to write on top of it, which is a fold; so does a card sent
      // back to its authors: it stays one card they redo, not a new one every time.
      const authors = await storedAuthorsOf(userId, card.id, transaction);
      const sameJob =
        proposal.onPending === undefined && card.clash === null
          ? await sameJobAuthors(userId, proposer, authors, transaction)
          : new Set<number>();
      const step = {
        proposer,
        proposal,
        operation,
        targetId,
        base,
        fresh,
        card,
        reason,
        transaction,
      };
      return sameJob.size > 0 ? replaceCard({ ...step, authors, sameJob }) : foldIntoCard(step);
    }
    fresh ??= spec.validate(operation, await spec.merge(base, proposal.fields, context));
    return newCard(
      {
        proposer,
        kind: proposal.kind,
        operation,
        targetId,
        base,
        proposed: fresh,
        given: proposal.fields,
        reason,
      },
      transaction,
    );
  });
  return publishFiled(userId, filed);
};

export const proposeDelete = async (
  proposer: Proposer,
  proposal: LibraryDeleteProposal,
): Promise<Proposed> => {
  const { userId } = proposer;
  const reason = v.parse(LibraryChangeReasonSchema, proposal.reason);
  const { kind, targetId } = proposal;
  const filed = await sequelize.transaction(async (transaction): Promise<Filed> => {
    if (!agentAfterCard(proposer, isFoldable(kind))) await holdProposer(proposer, transaction);
    await lockItem({ userId, kind, operation: 'delete', targetId }, transaction);
    const base = await specs[kind].current(userId, targetId, transaction, false);
    if (base === null) throw new LibraryError(`No such ${kind}: ${targetId}`, 'notFound');
    // a delete has nothing to merge: the item's delete asked for twice is one card with both authors
    const card = await pendingCardOf(
      userId,
      { kind, operation: 'delete', targetId, name: null },
      transaction,
    );
    if (agentAfterCard(proposer, isFoldable(kind))) await holdProposer(proposer, transaction);
    if (card !== null) {
      await refuseNotAuthor(userId, card, proposer, transaction);
      await writeToCard({ proposer, card, reason }, null, null, transaction);
      return { id: card.id, replaced: [], foldedInto: card.id };
    }
    await checkCap(proposer, 0, transaction);
    const row = await LibraryChange.create(
      {
        userId,
        proposerSessionId: proposer.sessionId,
        proposerAgentId: proposer.agentId,
        kind,
        operation: 'delete',
        targetId,
        base,
        proposed: base,
        changedFields: [],
        reason,
      },
      { transaction },
    );
    await addAuthor(
      userId,
      row.id,
      { agentId: proposer.agentId, sessionId: proposer.sessionId, reason },
      transaction,
    );
    return { id: row.id, replaced: [], foldedInto: null };
  });
  return publishFiled(userId, filed);
};
