import { sequelize } from '../../database/models';
import ArtifactMark from '../../database/models/ArtifactMark';
import { MarkEditBodySchema } from '../../../shared/validation/Artifact';
import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import { attempt, checkArtifactId, noSuchMark, parseInput } from './errors';
import type { ArtifactResult } from './errors';
import { deleteMarkRow, editMarkRow, OWNER_ACTOR, undeleteMarkRow } from './markEditing';
import type { MarkEditing, MarkEditResult } from './markEditing';
import { viewOfMark } from './markView';

const asOwner = (transaction: MarkEditing['transaction']): MarkEditing => ({
  actor: { name: OWNER_ACTOR, inbox: null },
  at: new Date(),
  transaction,
});

const onOwnedMark = async (
  userId: number,
  artifactId: string,
  markId: number,
  change: (context: MarkEditing, row: ArtifactMark) => Promise<MarkEditResult>,
): Promise<ArtifactResult<ArtifactMarkView>> =>
  attempt(async () =>
    sequelize.transaction(async (transaction) => {
      checkArtifactId(artifactId);
      const row = await ArtifactMark.findOne({
        where: { id: markId, artifactId, userId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (row === null) throw noSuchMark();
      return viewOfMark((await change(asOwner(transaction), row)).row);
    }),
  );

export const editMark = async (
  userId: number,
  artifactId: string,
  markId: number,
  body: unknown,
): Promise<ArtifactResult<ArtifactMarkView>> => {
  const parsed = parseInput(MarkEditBodySchema, body);
  if (!parsed.ok) return parsed;
  return onOwnedMark(userId, artifactId, markId, async (context, row) =>
    editMarkRow(context, row, parsed.value),
  );
};

export const deleteMark = async (
  userId: number,
  artifactId: string,
  markId: number,
): Promise<ArtifactResult<ArtifactMarkView>> =>
  onOwnedMark(userId, artifactId, markId, deleteMarkRow);

export const undeleteMark = async (
  userId: number,
  artifactId: string,
  markId: number,
): Promise<ArtifactResult<ArtifactMarkView>> =>
  onOwnedMark(userId, artifactId, markId, undeleteMarkRow);
