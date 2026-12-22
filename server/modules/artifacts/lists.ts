import { Op } from 'sequelize';
import type { WhereOptions } from 'sequelize';
import Artifact from '../../database/models/Artifact';
import type { ArtifactRow } from '../../database/models/Artifact';
import { ArtifactListQuerySchema } from '../../../shared/validation/Artifact';
import type { ArtifactView } from '../../../shared/validation/Artifact';
import { viewOfArtifact } from './artifacts';
import { attempt, parseInput } from './errors';
import type { ArtifactResult } from './errors';
import { summariesAtLatest } from './frames';
import { NOT_SHARED, sharingOfArtifacts } from './sharing';

const viewsOf = async (rows: Array<Artifact>): Promise<Array<ArtifactView>> => {
  const ids = rows.map((row) => row.id);
  const [summaries, sharings] = await Promise.all([
    summariesAtLatest(ids),
    sharingOfArtifacts(ids),
  ]);
  return rows.map((row) =>
    viewOfArtifact(
      row,
      summaries.get(row.id) ?? { frameCount: 0, kinds: [] },
      sharings.get(row.id) ?? NOT_SHARED,
    ),
  );
};

const NEWEST_EDIT_FIRST: Array<[string, string]> = [
  ['updatedAt', 'DESC'],
  ['id', 'ASC'],
];

export const listArtifacts = async (
  userId: number,
  query: unknown,
): Promise<ArtifactResult<Array<ArtifactView>>> => {
  const parsed = parseInput(ArtifactListQuerySchema, query ?? {});
  if (!parsed.ok) return parsed;
  const { projectId } = parsed.value;
  const where: WhereOptions<ArtifactRow> = {
    userId,
    archivedAt: { [Op.is]: null },
    ...(projectId === undefined ? {} : { projectId }),
  };
  return attempt(async () => viewsOf(await Artifact.findAll({ where, order: NEWEST_EDIT_FIRST })));
};

export const listArtifactsMadeBy = async (
  userId: number,
  sessionIds: ReadonlyArray<string>,
): Promise<ArtifactResult<Array<ArtifactView>>> => {
  if (sessionIds.length === 0) return { ok: true, value: [] };
  return attempt(async () =>
    viewsOf(
      await Artifact.findAll({
        where: {
          userId,
          archivedAt: { [Op.is]: null },
          createdBySessionId: { [Op.in]: [...sessionIds] },
        },
        order: NEWEST_EDIT_FIRST,
      }),
    ),
  );
};
