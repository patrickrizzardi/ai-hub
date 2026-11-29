import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import LibraryChange from '../../database/models/LibraryChange';
import {
  LibraryChangeApproveSchema,
  LibraryChangeQuerySchema,
  LibraryChangeReasonSchema,
  LibraryChangeRejectSchema,
  readableChangeFields,
} from '../../../shared/validation/LibraryChange';
import type {
  LibraryChangeApproval,
  LibraryChangeDetail,
  LibraryChangeEntry,
  LibraryChangeFields,
  LibraryChangeKind,
  LibraryChangeOperation,
  LibraryChangeProposal,
  LibraryDeleteImpact,
  LibraryDeleteProposal,
} from '../../../shared/validation/LibraryChange';
import { changedFieldsOf, conflict, specs, unchangedSince } from './changeKinds';
import { holdChartLock } from '../org/org';
import { issuesText } from '../validation/issueText';
import { LibraryError } from './errors';
import { publishRowUpdated } from './rowUpdated';

/*
 * Library change requests (shared/validation/LibraryChange.ts has the shapes and the routes): what
 * an agent's write or delete tool proposes, and the owner's approval or rejection of it. A proposal
 * changes nothing in the library; only an approval applies it. Each kind's own reads and writes are
 * in changeKinds.ts.
 *
 * proposeChange is called by the hub op bound to the proposing session (sessions/hubLibraryWrite.ts).
 * For an update it reads the item (another user's id is the same 'notFound' as a missing one),
 * takes the fields the tool gave over the item's current fields, so `proposed` is the whole item
 * after the change and the diff against `base` shows exactly what changes, and checks the result
 * with the schema and ownership checks the item's own REST save uses (the shared schemas, the
 * library's assertOwned, and rolesOwned below, which tests roles as assertRolesOwned does and names
 * the ids it refuses). A proposal they refuse, a rule, runbook or role name the
 * owner already uses (a role's ignoring case, as its unique index does), a change that changes nothing, or one past MAX_PENDING_PER_AGENT pending from
 * one agent, throws (ValiError or LibraryError) and writes no row. A proposal for an item the same
 * agent already has a pending request for (same kind and targetId; for a create, same kind and
 * name) replaces that request in the same transaction: the earlier one is marked replaced, with
 * replacedById the new one, and does not count toward the cap. The new request's base is the item
 * as it is now. One agent's proposals run one at a time (its agents row is locked), so two at once
 * can neither both slip under the cap nor both stay pending for one item.
 *
 * proposeDelete records a delete the same way: the item must be the user's, its fields now are
 * stored as both `base` and `proposed` (nothing is proposed but its removal), and changedFields is
 * empty. Replacement goes by operation as well as item: a second delete of one item by one agent
 * replaces its earlier pending delete, and a pending delete and a pending update of one item stay
 * two requests, so the owner decides each and neither swallows the other.
 *
 * approveChange locks the request and, for an update or a delete, the item, re-reads the item and
 * refuses while it differs from `base`, is gone, or the name it asks for is taken now (refusalOf),
 * leaving the request pending. Otherwise it applies `proposed` through the library's own save or
 * update, or removes the item through its own delete, in the same transaction that marks the
 * request approved, so the item and the status never disagree. A deleted agent goes as the
 * Library's own delete takes it, a live session of it included: that session keeps running and
 * keeps its history, its agent cleared (sessions_agent_fkey). An
 * apply that throws rolls both back; the error is then recorded as applyError on the still-pending
 * request. rejectChange marks it rejected with the owner's note. Only a pending request can be
 * decided; a second decision, or one on a replaced request, is a 'conflict'.
 *
 * An SSH access request (kind sshAccess, hostAccess/sshRequestSpec.ts) goes the same way, always a
 * create, replacing the agent's pending request of the kind whatever hours it asks for (replacesAny).
 * Its approval is refused, leaving it pending, while the agent is gone or may not ask, SSH is
 * switched off or the user has no server (the kind's `refusal`), and writes the agent's SSH access
 * layer in the approval's transaction. A pending one is withdrawn (status withdrawn, a reason in
 * decisionNote) when the owner switches asking off for the agent, or SSH off, and restored
 * (restoreChange) by the owner's Undo while nothing newer is waiting and nothing refuses it.
 *
 * Every write here (a new request, the one it replaced, a decision, an applyError) is pushed to the owner's clients as a
 * rowUpdated libraryChange with the request's entry, and an approval also pushes the item it
 * changed, as its own REST save would return it. Telling the proposing session is the caller's
 * (sessions/changeDecisions.ts), since that path belongs to the sessions module.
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
// Holds the proposer's row (the user's, for the hub's) so its proposals, replacements and cap run in turn.
const holdProposer = async (proposer: Proposer, transaction: Transaction): Promise<void> => {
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
 * The proposing agent's pending requests the new one replaces: those of the same operation for the
 * same item, by kind and targetId for an update or a delete, by kind and the name it asks for for a
 * create. Another agent's are never among them. Read under the agent's lock (holdProposer).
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

// Refuses past the cap on the agent's pending requests; the ones this proposal replaces do not
// count, so proposing again for an item never runs into it.
const checkCap = async (
  proposer: Proposer,
  replacing: number,
  transaction: Transaction,
): Promise<void> => {
  if (proposer.agentId === null) return;
  const pending =
    (await LibraryChange.count({
      where: { userId: proposer.userId, proposerAgentId: proposer.agentId, status: 'pending' },
      transaction,
    })) - replacing;
  if (pending >= MAX_PENDING_PER_AGENT) {
    throw conflict(
      `You already have ${pending} changes waiting for the owner's decision, the most one agent may have. Wait for the owner to decide on them before you propose more.`,
    );
  }
};

export const ENTRY_COLUMNS = `"c"."id", "c"."kind", "c"."operation", "c"."targetId",
  COALESCE("c"."base"->>'name', "c"."proposed"->>'name') AS "targetName",
  "c"."proposerAgentId", "a"."name" AS "proposerAgentName", "c"."proposerSessionId", "c"."reason",
  "c"."status", "c"."changedFields", "c"."decisionNote", "c"."applyError", "c"."createdAt",
  "c"."decidedAt", "c"."replacedById", "c"."inChat"`;

export type EntryRow = Omit<LibraryChangeEntry, 'createdAt' | 'decidedAt'> & {
  createdAt: Date;
  decidedAt: Date | null;
};

export const entryOf = ({ createdAt, decidedAt, ...row }: EntryRow): LibraryChangeEntry => ({
  ...row,
  createdAt: createdAt.toISOString(),
  decidedAt: decidedAt?.toISOString() ?? null,
});

export const STATUSES = {
  pending: ['pending'],
  decided: ['approved', 'rejected', 'replaced', 'withdrawn'],
  all: ['pending', 'approved', 'rejected', 'replaced', 'withdrawn'],
} as const;

// The user's requests, newest first; status picks pending (the default), decided, or all.
export const findChanges = async (
  userId: number,
  query: unknown,
): Promise<Array<LibraryChangeEntry>> => {
  const { status } = v.parse(LibraryChangeQuerySchema, query ?? {});
  const rows = await sequelize.query<EntryRow>(
    `SELECT ${ENTRY_COLUMNS}
     FROM "libraryChanges" AS "c" LEFT JOIN "agents" AS "a" ON "a"."id" = "c"."proposerAgentId"
     WHERE "c"."userId" = :userId AND "c"."status" IN (:statuses) AND NOT "c"."inChat"
     ORDER BY "c"."createdAt" DESC, "c"."id" DESC`,
    { replacements: { userId, statuses: [...STATUSES[status]] }, type: QueryTypes.SELECT },
  );
  return rows.map(entryOf);
};

type DetailRow = EntryRow & { base: LibraryChangeFields | null; proposed: LibraryChangeFields };

const detailRow = async (userId: number, id: number): Promise<DetailRow> => {
  const [row] = await sequelize.query<DetailRow>(
    `SELECT ${ENTRY_COLUMNS}, "c"."base", "c"."proposed"
     FROM "libraryChanges" AS "c" LEFT JOIN "agents" AS "a" ON "a"."id" = "c"."proposerAgentId"
     WHERE "c"."userId" = :userId AND "c"."id" = :id`,
    { replacements: { userId, id }, type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new LibraryError('No such change', 'notFound');
  return {
    ...row,
    base: readableChangeFields(row.base),
    proposed: readableChangeFields(row.proposed),
  };
};

const findEntry = async (userId: number, id: number): Promise<LibraryChangeEntry> => {
  const { base: _base, proposed: _proposed, ...entry } = await detailRow(userId, id);
  return entryOf(entry);
};

type Decidable = Pick<
  LibraryChange,
  'id' | 'kind' | 'operation' | 'targetId' | 'base' | 'proposed'
>;

const STAYS_PENDING = 'It stays pending: reject it, and the agent can propose again.';

/*
 * Why approving the request now would be refused for what changed since it was proposed, or null:
 * an update or a delete whose item is gone or differs from `base`, or a name it asks for that
 * another item of the owner's now has. `current` is the item's fields now, null for a create.
 */
const refusalOf = async (
  userId: number,
  change: Decidable,
  current: LibraryChangeFields | null,
  transaction?: Transaction,
): Promise<string | null> => {
  const spec = specs[change.kind];
  if (change.operation === 'delete') {
    if (current === null) return `The ${change.kind} is gone already.`;
    return change.base === null || !unchangedSince(current, change.base)
      ? `The ${change.kind} has changed since this delete was proposed.`
      : null;
  }
  if (change.operation === 'update') {
    if (current === null) return `The ${change.kind} it changes no longer exists.`;
    if (change.base === null || !unchangedSince(current, change.base)) {
      return `The ${change.kind} has changed since this change was proposed.`;
    }
  }
  const own = await spec.refusal?.(userId, change.proposed);
  if (own !== undefined && own !== null) return own;
  const { name } = change.proposed;
  if (await spec.nameTaken(userId, name, change.targetId, transaction)) {
    return `You already have another ${change.kind} named ${name}.`;
  }
  return null;
};

const currentOf = async (
  userId: number,
  change: Decidable,
  transaction?: Transaction,
): Promise<LibraryChangeFields | null> =>
  change.targetId === null
    ? null
    : specs[change.kind].current(userId, change.targetId, transaction, transaction !== undefined);

// One request whole, with the item as it is now and whether an approval would be refused for it.
export const findChange = async (userId: number, id: number): Promise<LibraryChangeDetail> => {
  const row = await detailRow(userId, id);
  const current = await currentOf(userId, row);
  const stale = row.status === 'pending' && (await refusalOf(userId, row, current)) !== null;
  const standing =
    row.status === 'pending' && row.kind === 'sshAccess'
      ? ((await specs.sshAccess.standing?.(userId, row.proposed)) ?? null)
      : null;
  const impact: LibraryDeleteImpact | null =
    row.operation === 'delete' && current !== null && row.targetId !== null
      ? await specs[row.kind].impact(userId, row.targetId)
      : null;
  const { base, proposed, ...entry } = row;
  // the row's kind decides which field set base, proposed and current are; SQL cannot say so
  return {
    ...entryOf(entry),
    base,
    proposed,
    current: standing ?? current,
    stale,
    impact,
  } as LibraryChangeDetail;
};

export const publishChange = async (userId: number, id: number): Promise<void> => {
  publishRowUpdated(userId, {
    type: 'rowUpdated',
    kind: 'libraryChange',
    row: await findEntry(userId, id),
  });
};

// The new request, and the earlier one of the same agent's it replaced, if any.
export interface Proposed {
  entry: LibraryChangeEntry;
  replaced: Array<number>;
}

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

export const proposeChange = async (
  proposer: Proposer,
  proposal: LibraryChangeProposal,
): Promise<Proposed> => {
  const { userId } = proposer;
  const reason = v.parse(LibraryChangeReasonSchema, proposal.reason);
  const spec = specs[proposal.kind];
  // the org chart is the user's one chart, so its id is the user's
  const targetId = proposal.kind === 'org' ? userId : proposal.targetId;
  const operation = targetId === null ? 'create' : 'update';
  const { id, replaced } = await sequelize.transaction(async (transaction) => {
    await holdProposer(proposer, transaction);
    const base =
      targetId === null ? null : await spec.current(userId, targetId, transaction, false);
    if (targetId !== null && base === null) {
      throw new LibraryError(`No such ${proposal.kind}: ${targetId}`, 'notFound');
    }
    const proposed = spec.validate(
      operation,
      await spec.merge(base, proposal.fields, { userId, transaction }),
    );
    await spec.owned(userId, targetId, proposed, transaction);
    if (await spec.nameTaken(userId, proposed.name, targetId, transaction)) {
      throw conflict(`name: you already have a ${proposal.kind} named ${proposed.name}`);
    }
    const changedFields = spec.changed?.(base, proposed) ?? changedFieldsOf(base, proposed);
    if (changedFields.length === 0) {
      throw conflict(`This changes nothing: the ${proposal.kind} already has these fields.`);
    }
    const predecessors = await predecessorsOf(
      proposer,
      {
        kind: proposal.kind,
        operation,
        targetId,
        name: spec.replacesAny === true ? null : proposed.name,
      },
      transaction,
    );
    await checkCap(proposer, predecessors.length, transaction);
    const row = await LibraryChange.create(
      {
        userId,
        proposerSessionId: proposer.sessionId,
        proposerAgentId: proposer.agentId,
        kind: proposal.kind,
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
    return {
      id: row.id,
      replaced: await replacePending(userId, predecessors, row.id, transaction),
    };
  });
  const entry = await findEntry(userId, id);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'libraryChange', row: entry });
  for (const old of replaced) await publishChange(userId, old);
  return { entry, replaced };
};

export const proposeDelete = async (
  proposer: Proposer,
  proposal: LibraryDeleteProposal,
): Promise<Proposed> => {
  const { userId } = proposer;
  const reason = v.parse(LibraryChangeReasonSchema, proposal.reason);
  const { kind, targetId } = proposal;
  const { id, replaced } = await sequelize.transaction(async (transaction) => {
    await holdProposer(proposer, transaction);
    const base = await specs[kind].current(userId, targetId, transaction, false);
    if (base === null) throw new LibraryError(`No such ${kind}: ${targetId}`, 'notFound');
    const predecessors = await predecessorsOf(
      proposer,
      { kind, operation: 'delete', targetId, name: base.name },
      transaction,
    );
    await checkCap(proposer, predecessors.length, transaction);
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
    return {
      id: row.id,
      replaced: await replacePending(userId, predecessors, row.id, transaction),
    };
  });
  const entry = await findEntry(userId, id);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'libraryChange', row: entry });
  for (const old of replaced) await publishChange(userId, old);
  return { entry, replaced };
};

// The request, locked for the transaction; refused unless it is the user's and still pending.
export const pendingChange = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<LibraryChange> => {
  const row = await LibraryChange.findOne({
    where: { id, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (row === null) throw new LibraryError('No such change', 'notFound');
  if (row.status === 'replaced') {
    throw conflict(`Change ${id} was replaced by change ${row.replacedById ?? 'a newer one'}.`);
  }
  if (row.status !== 'pending') throw conflict(`Change ${id} was ${row.status} already.`);
  return row;
};

// An error the apply step threw, carried out of the transaction so it is recorded after the
// rollback; nothing else in an approval is one.
class ApplyFailure extends Error {
  override readonly name = 'ApplyFailure';
  readonly reason: unknown;

  constructor(reason: unknown) {
    super('The approved change could not be applied');
    this.reason = reason;
  }
}

// The apply error as the owner reads it: a library refusal or a field the schema refused by name,
// anything else a fixed text (the error itself is logged by the route).
const applyErrorText = (error: unknown): string | null => {
  if (error instanceof LibraryError) return error.message;
  return error instanceof v.ValiError ? issuesText(error.issues) : null;
};

const recordApplyError = async (
  userId: number,
  id: number,
  failure: ApplyFailure,
): Promise<never> => {
  const text = applyErrorText(failure.reason);
  await LibraryChange.update(
    { applyError: text ?? 'The hub could not apply it.' },
    { where: { id, userId, status: 'pending' } },
  );
  await publishChange(userId, id);
  if (text === null) throw failure.reason;
  throw conflict(`Change ${id} could not be applied: ${text}. ${STAYS_PENDING}`);
};

// The applied item's row to the owner's clients. It comes after the commit, so a failed read is
// logged and never fails the approval (rowUpdated.ts: a client reloads over GET anyway).
const pushItem = async (userId: number, kind: LibraryChangeKind, id: number): Promise<void> => {
  try {
    await specs[kind].push(userId, id);
  } catch (error) {
    console.error(`Pushing the ${kind} ${id} an approved change applied failed`, error);
  }
};

// Applies an approved request: its fields through the item's save or update, or for a delete its
// removal through the item's own delete. Answers with the item's id.
const applyOf = async (
  userId: number,
  change: Decidable,
  transaction: Transaction,
): Promise<number> => {
  const spec = specs[change.kind];
  if (change.operation === 'delete' && change.targetId !== null) {
    await spec.remove(userId, change.targetId, transaction);
    return change.targetId;
  }
  return spec.apply(userId, change.targetId, change.proposed, transaction);
};

/*
 * The request as this approval decides it: itself, or for an approval with a body of its own (an
 * `until`, SSH access only) the request the kind's `approvedWith` makes of it. A body that asks for
 * something a kind does not take is a 'conflict', so an approval never silently ignores what the owner
 * asked for.
 */
const approvedAs = async (
  userId: number,
  change: LibraryChange,
  approval: LibraryChangeApproval,
  transaction: Transaction,
): Promise<LibraryChangeFields> => {
  const { approvedWith } = specs[change.kind];
  if (approval.until === undefined) return change.proposed;
  if (approvedWith === undefined) {
    throw conflict(`A ${change.kind} request is approved as it is: it takes no \`until\`.`);
  }
  return approvedWith(userId, change.proposed, approval, transaction);
};

export const approveChange = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<LibraryChangeDetail> => {
  // a POST with no body approves it as asked
  const approval = v.parse(
    LibraryChangeApproveSchema,
    typeof body === 'object' && body !== null ? body : {},
  );
  try {
    const { kind, targetId } = await sequelize.transaction(async (transaction) => {
      const pending = await pendingChange(userId, id, transaction);
      const change: Decidable = {
        id: pending.id,
        kind: pending.kind,
        operation: pending.operation,
        targetId: pending.targetId,
        base: pending.base,
        proposed: await approvedAs(userId, pending, approval, transaction),
      };
      if (change.operation === 'delete' && change.kind === 'agent') {
        // the chart lock before the agent's row, the order every chart write takes them in
        await holdChartLock(userId, transaction);
      }
      const refusal = await refusalOf(
        userId,
        change,
        await currentOf(userId, change, transaction),
        transaction,
      );
      if (refusal !== null) {
        throw conflict(`Change ${id} was not applied: ${refusal} ${STAYS_PENDING}`);
      }
      const applied = await applyOf(userId, change, transaction).catch((error: unknown) => {
        throw new ApplyFailure(error);
      });
      await LibraryChange.update(
        {
          status: 'approved',
          decidedAt: new Date(),
          targetId: applied,
          applyError: null,
          inChat: false,
          // an SSH access request approved for another time keeps what was granted
          ...(change.proposed === pending.proposed ? {} : { proposed: change.proposed }),
        },
        { where: { id, userId }, transaction },
      );
      return { kind: change.kind, targetId: change.operation === 'delete' ? null : applied };
    });
    // a deleted item has no row to push; the clients reload the library list on the decision
    if (targetId !== null) await pushItem(userId, kind, targetId);
  } catch (error) {
    if (error instanceof ApplyFailure) await recordApplyError(userId, id, error);
    throw error;
  }
  await publishChange(userId, id);
  return findChange(userId, id);
};

export const rejectChange = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<LibraryChangeDetail> => {
  // a POST with no body is a rejection with no note
  const { note } = v.parse(
    LibraryChangeRejectSchema,
    typeof body === 'object' && body !== null ? body : {},
  );
  await sequelize.transaction(async (transaction) => {
    await pendingChange(userId, id, transaction);
    await LibraryChange.update(
      {
        status: 'rejected',
        inChat: false,
        decidedAt: new Date(),
        decisionNote: note === undefined || note === '' ? null : note,
      },
      { where: { id, userId }, transaction },
    );
  });
  await publishChange(userId, id);
  return findChange(userId, id);
};

/*
 * Withdraws the user's pending requests of one kind, all of them or one proposing agent's: status
 * withdrawn, decidedAt now, `why` in decisionNote, and each pushed. The owner did it by switching
 * something off, so no request is decided either way. A request being approved at this moment is
 * decided first (the update waits for its row lock and then finds it no longer pending). Answers the
 * withdrawn entries, oldest first. The proposing session is the caller's to tell
 * (sessions/changeDecisions.ts).
 */
export const withdrawPending = async (
  userId: number,
  scope: { kind: LibraryChangeKind; agentId?: number },
  why: string,
): Promise<Array<LibraryChangeEntry>> => {
  const [, rows] = await LibraryChange.update(
    { status: 'withdrawn', decidedAt: new Date(), decisionNote: why, inChat: false },
    {
      where: {
        userId,
        kind: scope.kind,
        status: 'pending',
        ...(scope.agentId === undefined ? {} : { proposerAgentId: scope.agentId }),
      },
      returning: true,
    },
  );
  const ids = rows.map(({ id }) => id).toSorted((a, b) => a - b);
  const entries: Array<LibraryChangeEntry> = [];
  for (const id of ids) {
    await publishChange(userId, id);
    entries.push(await findEntry(userId, id));
  }
  return entries;
};

/*
 * The owner's Undo of a withdrawal: the withdrawn request is pending again, as it was, with no
 * decision. Refused ('conflict') unless it is withdrawn, while its kind's own refusal holds (the
 * agent may ask, SSH is on, the user has a server), or while the agent has a newer request waiting,
 * since an agent has one at a time. 'notFound' for a request that is not the user's.
 */
export const restoreChange = async (userId: number, id: number): Promise<LibraryChangeDetail> => {
  await sequelize.transaction(async (transaction) => {
    const change = await LibraryChange.findOne({
      where: { id, userId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (change === null) throw new LibraryError('No such change', 'notFound');
    if (change.status !== 'withdrawn') {
      throw conflict(
        `Change ${id} is ${change.status}, not withdrawn, so there is nothing to restore.`,
      );
    }
    // Only an SSH access request is withdrawn by a switch the owner can undo; a Library change the
    // agent withdrew stays withdrawn, and refusalOf here (no current item) would misjudge it.
    if (change.kind !== 'sshAccess') {
      throw conflict(
        `Change ${id} is a ${change.kind} request the agent withdrew, so it cannot be restored.`,
      );
    }
    if (change.proposerAgentId === null) {
      throw conflict(`The agent that asked for change ${id} no longer exists.`);
    }
    const proposer = {
      userId,
      agentId: change.proposerAgentId,
      sessionId: change.proposerSessionId ?? '',
    };
    await holdProposer(proposer, transaction);
    const refusal = await refusalOf(userId, change, null, transaction);
    if (refusal !== null) throw conflict(`Change ${id} was not restored: ${refusal}`);
    const newer = await LibraryChange.count({
      where: {
        userId,
        kind: change.kind,
        proposerAgentId: change.proposerAgentId,
        status: 'pending',
      },
      transaction,
    });
    if (newer > 0) {
      throw conflict(`Change ${id} was not restored: the agent has a newer request waiting.`);
    }
    await LibraryChange.update(
      { status: 'pending', decidedAt: null, decisionNote: null },
      { where: { id, userId }, transaction },
    );
  });
  await publishChange(userId, id);
  return findChange(userId, id);
};

/*
 * Ends a request's wait in chat: it was waiting only in the asking session's chat (inChat) and is
 * now the Inbox's too, because the call stopped waiting for the owner (its time ran out or its run
 * ended). Only a request still pending and in chat changes; one decided meanwhile is left alone.
 * Answers whether it moved, and pushes the entry when it did.
 */
export const moveToInbox = async (userId: number, id: number): Promise<boolean> => {
  const [, rows] = await LibraryChange.update(
    { inChat: false },
    { where: { id, userId, status: 'pending', inChat: true }, returning: true },
  );
  if (rows.length === 0) return false;
  await publishChange(userId, id);
  return true;
};

// At start, before the hub answers anything: the calls that waited on requests in chat died with
// the last process, so each request moves to the Inbox. Answers how many.
export const endChatHolds = async (): Promise<number> => {
  const [, rows] = await LibraryChange.update(
    { inChat: false },
    { where: { inChat: true }, returning: ['id'] },
  );
  return rows.length;
};
