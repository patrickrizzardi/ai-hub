import type { Transaction } from 'sequelize';
import { sequelize } from '../../../database/models';
import ArtifactMark from '../../../database/models/ArtifactMark';
import ArtifactShare from '../../../database/models/ArtifactShare';
import type { MarkEvent } from '../../../../hub-share/markEvents';
import { ArtifactError } from '../errors';
import { deleteMarkRow, editMarkRow, recordMarkEvent, undeleteMarkRow } from '../markEditing';
import type { MarkEditing, MarkEditResult } from '../markEditing';

export type EventOutcome = 'applied' | 'refused' | 'unknown';

const isAuthor = (mark: ArtifactMark, event: MarkEvent): boolean =>
  event.email === null
    ? mark.authorEmail === null && mark.guestId !== null && mark.guestId === event.guestId
    : mark.authorEmail === event.email;

const refusalOf = (share: ArtifactShare, mark: ArtifactMark, event: MarkEvent): string | null => {
  if (!isAuthor(mark, event)) return 'Only the author changes a mark';
  if (share.marks !== 'write') return 'The share does not take changes from viewers';
  if (event.email === null && share.access !== 'public') {
    return 'A guest can change marks of a public share only';
  }
  if (event.email !== null && share.access === 'email' && !share.emails.includes(event.email)) {
    return 'The email is no longer on the share';
  }
  return null;
};

const changeOf = async (
  context: MarkEditing,
  mark: ArtifactMark,
  event: MarkEvent,
): Promise<MarkEditResult> => {
  if (event.kind === 'edit') {
    return editMarkRow(context, mark, {
      comment: event.comment ?? undefined,
      shape: event.shape ?? undefined,
    });
  }
  return event.kind === 'delete' ? deleteMarkRow(context, mark) : undeleteMarkRow(context, mark);
};

const applyInTransaction = async (
  share: ArtifactShare,
  event: MarkEvent,
  transaction: Transaction,
): Promise<EventOutcome> => {
  const mark = await ArtifactMark.findOne({
    where: { shareId: share.id, submissionId: event.target },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (mark === null) return 'unknown';
  const current = await ArtifactShare.findByPk(share.id, { transaction });
  const context: MarkEditing = {
    actor: {
      name: event.email ?? `guest: ${mark.authorName ?? 'unknown'}`,
      inbox: { shareId: share.id, submissionId: event.id },
    },
    at: new Date(event.createdAt),
    transaction,
  };
  const refusal = current === null ? 'The share is gone' : refusalOf(current, mark, event);
  if (refusal !== null) {
    await recordMarkEvent(context, mark, event.kind, { comment: null, shape: null, refusal });
    return 'refused';
  }
  try {
    const result = await changeOf(context, mark, event);
    if (!result.changed) {
      await recordMarkEvent(context, mark, event.kind, {
        comment: null,
        shape: null,
        refusal: null,
      });
    }
    return 'applied';
  } catch (error) {
    if (!(error instanceof ArtifactError) || error.kind === 'failed') throw error;
    await recordMarkEvent(context, mark, event.kind, {
      comment: null,
      shape: null,
      refusal: error.message,
    });
    return 'refused';
  }
};

export const applyOutsideEvent = async (
  share: ArtifactShare,
  event: MarkEvent,
): Promise<EventOutcome> =>
  sequelize.transaction(async (transaction) => applyInTransaction(share, event, transaction));
