import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import LibraryChange from '../../database/models/LibraryChange';
import {
  LibraryChangeApproveSchema,
  LibraryChangeRejectSchema,
} from '../../../shared/validation/LibraryChange';
import type {
  LibraryChangeApproval,
  LibraryChangeDetail,
  LibraryChangeEntry,
  LibraryChangeFields,
  LibraryChangeKind,
} from '../../../shared/validation/LibraryChange';
import { authorNames, countAuthors } from './changeAuthors';
import { errorText, isFoldable, reapplyForApproval } from './changeFold';
import { changedFieldsOf, conflict, specs } from './changeKinds';
import { holdProposer, markClash } from './changePropose';
import { currentOf, findChange, findEntry, publishChange, refusalOf } from './changeRead';
import type { Decidable } from './changeRead';
import { holdChartLock } from '../org/org';
import { LibraryError } from './errors';

export {
  findChange,
  findChangeForOwner,
  findChanges,
  publishChange,
  ENTRY_COLUMNS,
  STATUSES,
  entriesOf,
} from './changeRead';
export type { EntryRow } from './changeRead';
export { MAX_PENDING_PER_AGENT, proposeChange, proposeDelete } from './changePropose';
export type { Proposer } from './changePropose';
export { CardReturnedError } from './changeFiled';
export type { Proposed } from './changeFiled';

const STAYS_PENDING = 'It stays pending: reject it, and the agent can propose again.';

/*
 * Library change requests (shared/validation/LibraryChange.ts has the shapes and the routes): what
 * an agent's write or delete tool proposes, and the owner's approval or rejection of it. A proposal
 * changes nothing in the library; only an approval applies it. Each kind's own reads and writes are
 * in changeKinds.ts, how requests merge in changeFold.ts, who wrote a request in changeAuthors.ts.
 *
 * The owner sees one card per item. proposeChange is called by the hub op bound to the proposing
 * session (sessions/hubLibraryWrite.ts). For an update it reads the item (another user's id is the
 * same 'notFound' as a missing one), takes the fields the tool gave over the item's current
 * fields, so `proposed` is the whole item after the change and the diff against `base` shows
 * exactly what changes, and checks the result with the schema and ownership checks the item's own
 * REST save uses (the shared schemas, the library's assertOwned, and rolesOwned below). A proposal
 * they refuse, a rule, runbook or role name the owner already uses (a role's ignoring case, as its
 * unique index does), a change that changes nothing, or one past MAX_PENDING_PER_AGENT pending
 * cards the agent wrote to, throws (ValiError or LibraryError) and writes no row.
 *
 * A proposal for an item that already has a pending request (same kind and targetId and operation;
 * for a create, same kind and name), from any agent or session, never makes a second card. From the
 * same job as one of its authors (sameJob.ts) it is a revision: it replaces that author's
 * contribution (changePropose.ts replaceCard, a new card and the old one 'replaced'), the other
 * authors' edits made again on top. From an unrelated job it is folded into that one card
 * (foldProposal): the card's `base` becomes the item as it is now, its `proposed` the merge of the
 * card's changes and the proposal's, and the proposer is added to the card's authors with its
 * reason (libraryChangeAuthors); the proposer columns hold the latest. A proposal that clashes with
 * the card (the same field or lines changed differently) is refused as a 'conflict' that carries the
 * card's version, and nothing changes; the agent writes again with `onPending` set to the card's id
 * to put its fields on top of the card's. A pending delete takes further deletes of the item as
 * authors. A pending delete and a pending update of one item stay two cards. Folding is serialised
 * per item (an advisory lock) and, for the proposer, per agent (its agents row is locked).
 * Git actions, SSH access requests and toolchain requests are not merged (no isFoldable): they stay
 * as before, a new one replacing the same agent's pending request of the kind (status replaced,
 * replacedById the new one).
 *
 * proposeDelete records a delete the same way: the item must be the user's, its fields now are
 * stored as both `base` and `proposed` (nothing is proposed but its removal), and changedFields is
 * empty.
 *
 * approveChange locks the request and, for an update or a delete, the item, and re-reads the item.
 * An approval that names the card's `revision` (its author count when the owner read it) is refused
 * when the card was written to since, so a fold landing while the owner reads is never applied unseen.
 * An update whose item changed since `base` is reapplied onto the item as it is now (rebaseOnto) and
 * applied when that is clean; the request then records what was applied (base the item before,
 * proposed what it became). An item that is gone, a name another item has now, or changes that
 * clash with the item's own do not apply: the card is marked `clash`, stays pending and is sent back
 * to its authors (sessions/changeDecisions.ts tells their sessions), who write it again onto the
 * same card; a card nobody can redo (the item is gone) can only be dismissed. A card with a clash
 * cannot be approved. Otherwise it applies `proposed` through the library's own save or update, or
 * removes the item through its own delete, in the same transaction that marks the request approved,
 * so the item and the status never disagree. A deleted agent goes as the Library's own delete takes
 * it, a live session of it included: that session keeps running and keeps its history, its agent
 * cleared (sessions_agent_fkey). An apply that throws rolls both back; the error is then recorded as
 * applyError on the still-pending request. rejectChange marks it rejected with the owner's note (a
 * card that cannot be redone is dismissed this way). Only a pending request can be decided; a second
 * decision, or one on a replaced request, is a 'conflict'.
 *
 * An SSH access request (kind sshAccess, hostAccess/sshRequestSpec.ts) goes the same way, always a
 * create, replacing the agent's pending request of the kind whatever hours it asks for (replacesAny).
 * Its approval is refused, leaving it pending, while the agent is gone or may not ask, SSH is
 * switched off or the user has no server (the kind's `refusal`), and writes the agent's SSH access
 * layer in the approval's transaction. A pending one is withdrawn (status withdrawn, a reason in
 * decisionNote) when the owner switches asking off for the agent, or SSH off, and restored
 * (restoreChange) by the owner's Undo while nothing newer is waiting and nothing refuses it.
 *
 * Every write here (a new request, a fold, the one it replaced, a decision, a clash, an applyError)
 * is pushed to the owner's clients as a rowUpdated libraryChange with the request's entry, and an
 * approval also pushes the item it changed, as its own REST save would return it. Telling the
 * proposing sessions is the caller's (sessions/changeDecisions.ts), since that path belongs to the
 * sessions module.
 */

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

const decidablePending = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<LibraryChange> => {
  const row = await pendingChange(userId, id, transaction);
  if (row.held) {
    throw conflict(
      `Change ${id} is held for review and not yet in the Inbox: it cannot be decided until it is released.`,
    );
  }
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

const recordApplyError = async (
  userId: number,
  id: number,
  failure: ApplyFailure,
): Promise<never> => {
  const text = errorText(failure.reason);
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
    const decided = await sequelize.transaction(
      async (
        transaction,
      ): Promise<{ kind: LibraryChangeKind; targetId: number | null } | 'returned'> => {
        const pending = await decidablePending(userId, id, transaction);
        // a write lands on the card under this same row lock, so the count read here is the card
        // this approval applies: one written to since the owner read it is not what they approved
        if (approval.revision !== undefined) {
          const revision = await countAuthors(userId, id, transaction);
          if (revision !== approval.revision) {
            throw conflict(
              `Change ${id} was written to since you opened it. Nothing was applied: read it again and approve what it asks now.`,
            );
          }
        }
        if (pending.clash !== null) {
          const names = await authorNames(userId, id);
          throw conflict(
            pending.clash.redoable
              ? `Change ${id} cannot be approved: it is being updated${names.length === 0 ? '' : ` by ${names.join(', ')}`} because ${pending.clash.text}`
              : `Change ${id} cannot be applied and cannot be redone: ${pending.clash.text} Dismiss it.`,
          );
        }
        let change: Decidable = {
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
        let rebased: { base: LibraryChangeFields; changedFields: Array<string> } | null = null;
        if (isFoldable(change.kind)) {
          const current = await currentOf(userId, change, transaction);
          const outcome = await reapplyForApproval(
            {
              userId,
              kind: change.kind,
              operation: change.operation,
              targetId: change.targetId,
              transaction,
            },
            change,
            current,
          );
          if ('clash' in outcome) {
            // not applied, and not an error: the card goes back to its authors and stays one card
            await markClash(
              userId,
              id,
              { text: outcome.clash, redoable: outcome.redoable },
              transaction,
            );
            return 'returned';
          }
          change = { ...change, proposed: outcome.proposed };
          if (outcome.rebased && outcome.base !== null) {
            const spec = specs[change.kind];
            rebased = {
              base: outcome.base,
              changedFields:
                spec.changed?.(outcome.base, outcome.proposed) ??
                changedFieldsOf(outcome.base, outcome.proposed),
            };
          }
        } else {
          const refusal = await refusalOf(userId, change, transaction);
          if (refusal !== null) {
            throw conflict(`Change ${id} was not applied: ${refusal} ${STAYS_PENDING}`);
          }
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
            // an SSH access request approved for another time keeps what was granted; a request
            // reapplied onto a changed item keeps what was applied
            ...(change.proposed === pending.proposed ? {} : { proposed: change.proposed }),
            ...(rebased ?? {}),
          },
          { where: { id, userId }, transaction },
        );
        return { kind: change.kind, targetId: change.operation === 'delete' ? null : applied };
      },
    );
    if (decided === 'returned') {
      await publishChange(userId, id);
      return await findChange(userId, id);
    }
    const { kind, targetId } = decided;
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
    await decidablePending(userId, id, transaction);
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
 * The owner's Undo of a withdrawal: the withdrawn SSH access request is pending again, as it was.
 * Refused ('conflict') unless it is withdrawn and SSH access (a Library change an agent withdrew
 * stays withdrawn), while its refusal holds (the agent may ask, SSH is on, the user has a server),
 * or while the agent has a newer request waiting. 'notFound' for a request not the user's.
 */
export const restoreChange = async (userId: number, id: number): Promise<LibraryChangeDetail> => {
  await sequelize.transaction(async (transaction) => {
    const change = await LibraryChange.findOne({
      where: { id, userId },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (change === null) throw new LibraryError('No such change', 'notFound');
    if (change.status !== 'withdrawn' || change.kind !== 'sshAccess') {
      throw conflict(
        `Change ${id} is ${change.status} ${change.kind}, not a withdrawn SSH access request, so there is nothing to restore.`,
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
    const refusal = await refusalOf(userId, change, transaction);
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

export const markOpened = async (userId: number, id: number): Promise<LibraryChangeEntry> => {
  const [, rows] = await LibraryChange.update(
    { openedAt: new Date() },
    { where: { id, userId, held: false }, returning: ['id'] },
  );
  if (rows.length === 0) throw new LibraryError('No such change', 'notFound');
  await publishChange(userId, id);
  return findEntry(userId, id);
};
