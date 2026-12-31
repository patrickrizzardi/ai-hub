import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Project from '../../database/models/Project';
import { ProjectPinsSchema } from '../../../shared/validation/Project';
import { LibraryError } from '../library';
import { findAllProjects } from './projects';

const lockOwnedProjectIds = async (
  userId: number,
  transaction: Transaction,
): Promise<Set<number>> => {
  const rows = await Project.findAll({
    attributes: ['id'],
    where: { userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  return new Set(rows.map((row) => Number(row.id)));
};

export const replacePinnedProjects = async (
  userId: number,
  input: unknown,
): Promise<Array<Project>> => {
  const { ids } = v.parse(ProjectPinsSchema, input);
  await sequelize.transaction(async (transaction) => {
    const owned = await lockOwnedProjectIds(userId, transaction);
    const foreign = ids.filter((id) => !owned.has(id));
    if (foreign.length > 0) {
      throw new LibraryError(`No such project: ${foreign.join(', ')}`, 'notFound');
    }
    await sequelize.query(
      `UPDATE "projects" SET "pinPosition" = NULL WHERE "userId" = :userId AND "pinPosition" IS NOT NULL`,
      { replacements: { userId }, type: QueryTypes.UPDATE, transaction },
    );
    if (ids.length === 0) return;
    await sequelize.query(
      `UPDATE "projects" SET "pinPosition" = "pinned"."position" - 1
         FROM unnest(ARRAY[:ids]::bigint[]) WITH ORDINALITY AS "pinned"("id", "position")
        WHERE "projects"."id" = "pinned"."id" AND "projects"."userId" = :userId`,
      { replacements: { userId, ids }, type: QueryTypes.UPDATE, transaction },
    );
  });
  return findAllProjects(userId);
};
