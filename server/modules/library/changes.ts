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

const pushItem = async (userId: number, kind: LibraryChangeKind, id: number): Promise<void> => {
  try {
    await specs[kind].push(userId, id);
  } catch (error) {
    console.error(`Pushing the ${kind} ${id} an approved change applied failed`, error);
  }
};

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

const withdrawPending = async (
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

export const withdrawPendingAndTell = async (
  userId: number,
  scope: { kind: LibraryChangeKind; agentId?: number },
  why: string,
  tell: (change: LibraryChangeDetail) => Promise<void>,
): Promise<Array<LibraryChangeEntry>> => {
  const entries = await withdrawPending(userId, scope, why);
  for (const entry of entries) {
    try {
      await tell(await findChange(userId, entry.id));
    } catch (error) {
      console.error(
        `Telling the agent of the withdrawn ${scope.kind} request ${entry.id} failed`,
        error,
      );
    }
  }
  return entries;
};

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

export const moveToInbox = async (userId: number, id: number): Promise<boolean> => {
  const [, rows] = await LibraryChange.update(
    { inChat: false },
    { where: { id, userId, status: 'pending', inChat: true }, returning: true },
  );
  if (rows.length === 0) return false;
  await publishChange(userId, id);
  return true;
};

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
