import type { Transaction } from 'sequelize';
import type { MarkShape } from '../../../shared/validation/Artifact';
import ArtifactMark from '../../database/models/ArtifactMark';
import ArtifactMarkEdit from '../../database/models/ArtifactMarkEdit';
import type { MarkEditKind } from '../../database/models/ArtifactMarkEdit';
import { ArtifactError, invalidField } from './errors';
import { withinUndoWindow } from './markChange';

export const OWNER_ACTOR = 'owner';

export interface MarkActor {
  name: string;
  inbox: { shareId: string; submissionId: string } | null;
}

export interface MarkEditing {
  actor: MarkActor;
  at: Date;
  transaction: Transaction;
}

export interface MarkEditResult {
  row: ArtifactMark;
  changed: boolean;
}

export const recordMarkEvent = async (
  { actor, at, transaction }: MarkEditing,
  row: ArtifactMark,
  kind: MarkEditKind,
  outcome: { comment: string | null; shape: MarkShape | null; refusal: string | null },
): Promise<void> => {
  await ArtifactMarkEdit.create(
    {
      markId: row.id,
      kind,
      actor: actor.name,
      shareId: actor.inbox?.shareId ?? null,
      submissionId: actor.inbox?.submissionId ?? null,
      comment: outcome.comment,
      shape: outcome.shape,
      at,
      applied: outcome.refusal === null,
      refusal: outcome.refusal,
    },
    { transaction },
  );
};

export const editMarkRow = async (
  context: MarkEditing,
  row: ArtifactMark,
  edit: { comment?: string | undefined; shape?: MarkShape | undefined },
): Promise<MarkEditResult> => {
  if (row.deletedAt !== null) throw new ArtifactError('This mark was deleted', 'conflict');
  if (edit.shape !== undefined && edit.shape.type !== row.shape.type) {
    throw invalidField('shape', 'A mark is redrawn with the tool it was drawn with');
  }
  const updated = await row.update(
    {
      comment: edit.comment ?? row.comment,
      shape: edit.shape ?? row.shape,
      editedAt: context.at,
      editedByOwner: context.actor.name === OWNER_ACTOR && row.source === 'external',
    },
    { transaction: context.transaction },
  );
  await recordMarkEvent(context, updated, 'edit', {
    comment: edit.comment ?? null,
    shape: edit.shape ?? null,
    refusal: null,
  });
  return { row: updated, changed: true };
};

export const deleteMarkRow = async (
  context: MarkEditing,
  row: ArtifactMark,
): Promise<MarkEditResult> => {
  if (row.deletedAt !== null) return { row, changed: false };
  const updated = await row.update(
    { deletedAt: context.at, deletedBy: context.actor.name },
    { transaction: context.transaction },
  );
  await recordMarkEvent(context, updated, 'delete', { comment: null, shape: null, refusal: null });
  return { row: updated, changed: true };
};

export const undeleteMarkRow = async (
  context: MarkEditing,
  row: ArtifactMark,
): Promise<MarkEditResult> => {
  if (row.deletedAt === null) return { row, changed: false };
  if (row.deletedBy !== context.actor.name) {
    throw new ArtifactError('Only whoever deleted a mark can bring it back', 'conflict');
  }
  if (row.deletionSentAt !== null) {
    throw new ArtifactError('The deletion was already sent to an agent', 'conflict');
  }
  if (!withinUndoWindow(row.deletedAt, context.at)) {
    throw new ArtifactError('A deleted mark can be brought back for 10 seconds', 'conflict');
  }
  const updated = await row.update(
    { deletedAt: null, deletedBy: null },
    { transaction: context.transaction },
  );
  await recordMarkEvent(context, updated, 'undelete', {
    comment: null,
    shape: null,
    refusal: null,
  });
  return { row: updated, changed: true };
};
