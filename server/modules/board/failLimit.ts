import type { Transaction } from 'sequelize';
import Project from '../../database/models/Project';
import { DEFAULT_VERIFY_FAIL_LIMIT } from '../../../shared/validation/Project';

export const failLimitsOf = async (
  userId: number,
  projectIds: ReadonlyArray<number | null>,
  transaction?: Transaction | null,
): Promise<Map<number | null, number | null>> => {
  const ids = [...new Set(projectIds.filter((id) => id !== null))];
  const projects =
    ids.length === 0
      ? []
      : await Project.findAll({
          attributes: ['id', 'verifyFailLimit'],
          where: { userId, id: ids },
          ...(transaction === undefined || transaction === null ? {} : { transaction }),
        });
  const limits = new Map<number | null, number | null>(
    projects.map((project) => [project.id, project.verifyFailLimit]),
  );
  limits.set(null, DEFAULT_VERIFY_FAIL_LIMIT);
  return limits;
};

export const failLimitOf = async (
  userId: number,
  projectId: number | null,
  transaction?: Transaction | null,
): Promise<number | null> => {
  const limits = await failLimitsOf(userId, [projectId], transaction);
  return limits.has(projectId) ? (limits.get(projectId) ?? null) : DEFAULT_VERIFY_FAIL_LIMIT;
};

export const reachedFailLimit = (failed: number, limit: number | null): boolean =>
  limit !== null && failed >= limit;
