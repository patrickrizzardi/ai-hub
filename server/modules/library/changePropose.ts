import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import LibraryChange from '../../database/models/LibraryChange';
import { LibraryChangeReasonSchema } from '../../../shared/validation/LibraryChange';
import type {
  LibraryChangeFields,
  LibraryChangeKind,
  LibraryChangeOperation,
  LibraryChangeProposal,
  LibraryDeleteProposal,
} from '../../../shared/validation/LibraryChange';
import {
  addAuthor,
  agentNamesOf,
  authorNames,
  clearAsked,
  countPendingAuthored,
  isAuthor,
} from './changeAuthors';
import type { AuthorEntry, StoredAuthor } from './changeAuthors';
import { entryOf, foldProposal, givenFields, isFoldable, rebuildAround } from './changeFold';
import type { PendingCard } from './changeFold';
import { changedFieldsOf, conflict, specs } from './changeKinds';
import { publishFiled } from './changeFiled';
import type { Filed, Proposed } from './changeFiled';
import { LibraryError } from './errors';
import { withEditsApplied } from './itemEdits';
import { revisionOf, editsStart, textNoteFor } from './changeRevision';

export const MAX_PENDING_PER_AGENT = 25;

export interface Proposer {
  userId: number;
  agentId: number | null;
  sessionId: string | null;
}

const HUB_PROPOSAL_LOCK_WAIT_MS = 3000;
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

const predecessorsOf = async (
  proposer: Proposer,
  proposal: {
    kind: LibraryChangeKind;
    operation: LibraryChangeOperation;
    targetId: number | null;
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

const agentAfterCard = (proposer: Proposer, foldable: boolean): boolean =>
  foldable && proposer.agentId !== null;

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
      held: isFoldable(card.kind),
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

interface NewCard {
  proposer: Proposer;
  kind: LibraryChangeKind;
  operation: LibraryChangeOperation;
  targetId: number | null;
  base: LibraryChangeFields | null;
  proposed: LibraryChangeFields;
  given?: Record<string, unknown>;
  reason: string;
}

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
      held: isFoldable(kind),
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
  fresh: LibraryChangeFields | null;
  card: LibraryChange;
  reason: string;
  transaction: Transaction;
}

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
  authors: Array<StoredAuthor>;
  sameJob: ReadonlySet<number>;
  editedOnOwn: boolean;
  reason: string;
  transaction: Transaction;
}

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
  editedOnOwn,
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
      held: true,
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
  const goneFrom = new Set<number>();
  authors.forEach(({ agentId }, position) => {
    if (sameJob.has(position) && agentId !== null && agentId !== proposer.agentId) {
      goneFrom.add(agentId);
    }
  });
  return {
    id: row.id,
    replaced,
    replacedAuthors: await agentNamesOf(userId, [...goneFrom], transaction),
    foldedInto: null,
    ...textNoteFor(proposal, authors, sameJob, editedOnOwn),
    told: {
      replacedId: card.id,
      byId: row.id,
      sessions: [...told].map(([sessionId, stays]) => ({ sessionId, kept: stays })),
    },
  };
};

const assertOnPending = (proposal: LibraryChangeProposal, card: LibraryChange | null): void => {
  if (proposal.onPending !== undefined && proposal.onPending !== card?.id) {
    throw conflict(
      `Change ${proposal.onPending} is not waiting for the owner for this ${proposal.kind}, so there is nothing to write on top of. Leave out onPending.`,
    );
  }
};

const cardOf = async (
  userId: number,
  item: {
    kind: LibraryChangeKind;
    operation: LibraryChangeOperation;
    targetId: number | null;
    name: string | null;
  },
  transaction: Transaction,
): Promise<LibraryChange | null> =>
  isFoldable(item.kind) ? pendingCardOf(userId, item, transaction) : null;

const withEdits = (
  asked: LibraryChangeProposal,
  base: LibraryChangeFields | null,
  card: LibraryChange | null,
  own: { id: number; proposed: LibraryChangeFields } | null,
): LibraryChangeProposal => {
  if (asked.textEdits !== undefined) assertOnPending(asked, card);
  return withEditsApplied(asked, base, card, own);
};

export const proposeChange = async (
  proposer: Proposer,
  asked: LibraryChangeProposal,
): Promise<Proposed> => {
  const { userId } = proposer;
  const reason = v.parse(LibraryChangeReasonSchema, asked.reason);
  const spec = specs[asked.kind];
  const targetId = asked.kind === 'org' ? userId : asked.targetId;
  const operation: LibraryChangeOperation = targetId === null ? 'create' : 'update';
  const foldable = isFoldable(asked.kind);
  const filed = await sequelize.transaction(async (transaction): Promise<Filed> => {
    if (!agentAfterCard(proposer, foldable)) await holdProposer(proposer, transaction);
    if (foldable) {
      await lockItem({ userId, kind: asked.kind, operation, targetId }, transaction);
    }
    const base =
      targetId === null ? null : await spec.current(userId, targetId, transaction, false);
    if (targetId !== null && base === null) {
      throw new LibraryError(`No such ${asked.kind}: ${targetId}`, 'notFound');
    }
    const early =
      targetId === null
        ? null
        : await cardOf(userId, { kind: asked.kind, operation, targetId, name: null }, transaction);
    const { revision: earlyRevision, own } = await editsStart(
      { userId, proposer, transaction },
      { asked, base, card: early },
    );
    const proposal = withEdits(asked, base, early, own);
    const context = { userId, transaction };
    let fresh: LibraryChangeFields | null =
      proposal.kind === 'org'
        ? null
        : spec.validate(operation, await spec.merge(base, proposal.fields, context));
    const card =
      early ??
      (await cardOf(
        userId,
        { kind: proposal.kind, operation, targetId, name: fresh?.name ?? null },
        transaction,
      ));
    if (agentAfterCard(proposer, foldable)) await holdProposer(proposer, transaction);
    assertOnPending(proposal, card);
    if (card !== null) {
      const { authors, sameJob } =
        card === early && earlyRevision !== null
          ? earlyRevision
          : await revisionOf({ userId, proposer, proposal, card, transaction });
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
      return sameJob.size > 0
        ? replaceCard({ ...step, authors, sameJob, editedOnOwn: own !== null })
        : foldIntoCard(step);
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
        held: true,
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
