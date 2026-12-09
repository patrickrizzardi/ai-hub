import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../../database/models';
import type { ArtifactProofView } from '../../../../shared/validation/Artifact';

export const proofOf = async (
  artifactId: string,
  transaction?: Transaction,
): Promise<ArtifactProofView | null> => {
  const [row] = await sequelize.query<ArtifactProofView>(
    `SELECT "sessionId", "recordedAt", "prNumber", "prHeadSha", "prClosedAt"
       FROM "artifactProofs" WHERE "artifactId" = $1`,
    {
      bind: [artifactId],
      type: QueryTypes.SELECT,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  return row ?? null;
};

export interface ProofMediaFile {
  mime: string;
  bytes: number;
}

export const proofMediaOf = async (
  userId: number,
  mediaId: string,
): Promise<ProofMediaFile | null> => {
  const [row] = await sequelize.query<{ mime: string; bytes: string }>(
    `SELECT "mime", "bytes" FROM "artifactProofMedia" WHERE "id" = $1 AND "userId" = $2`,
    { bind: [mediaId, userId], type: QueryTypes.SELECT },
  );
  return row === undefined ? null : { mime: row.mime, bytes: Number(row.bytes) };
};
