import { ForeignKeyConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import OrgGroup from '../../database/models/OrgGroup';
import OrgGroupProject from '../../database/models/OrgGroupProject';
import OrgSeat from '../../database/models/OrgSeat';
import Project from '../../database/models/Project';
import { OrgGroupProjectsRequestSchema } from '../../../shared/validation/Org';
import type { OrgGroupView } from '../../../shared/validation/Org';
import { agentsProjectIds } from '../projects/agentAccess';
import { LibraryError } from '../library/errors';
import { withChartLock } from './chartLock';
import { groupView } from './orgViews';

/*
 * The projects linked to org groups (orgGroupProjects, migration 149; shared/validation/Org.ts).
 * Every agent whose seat is in a group may use the group's projects (projects/agentAccess.ts), so a
 * write here, a seat's move between groups and a group's delete change what agents may use. Those
 * writes name the agents they changed through trackProjectChanges, which compares each affected
 * agent's projects before and after, so the answer can carry exactly the rows that changed.
 *
 * Scoped to the caller like the rest of the chart: another user's group or project answers the same
 * 'notFound' as one that does not exist, naming the ids.
 */

// The projects linked to each group, ascending; a group with none has an empty list.
export const projectIdsByGroup = async (
  userId: number,
  groupIds: ReadonlyArray<number>,
  transaction?: Transaction,
): Promise<Map<number, Array<number>>> => {
  const byGroup = new Map<number, Array<number>>(groupIds.map((id) => [id, []]));
  if (groupIds.length === 0) return byGroup;
  const rows = await OrgGroupProject.findAll({
    where: { userId, groupId: [...groupIds] },
    order: [
      ['groupId', 'ASC'],
      ['projectId', 'ASC'],
    ],
    ...(transaction === undefined ? {} : { transaction }),
  });
  for (const { groupId, projectId } of rows) byGroup.get(groupId)?.push(projectId);
  return byGroup;
};

// The user's groups as views, by id.
export const groupViewsOf = async (
  userId: number,
  groups: ReadonlyArray<OrgGroup>,
  transaction?: Transaction,
): Promise<Array<OrgGroupView>> => {
  const projects = await projectIdsByGroup(
    userId,
    groups.map(({ id }) => id),
    transaction,
  );
  return groups.map((group) => groupView(group, projects.get(group.id) ?? []));
};

// The agents whose seat is in one of these groups, ascending.
export const agentIdsInGroups = async (
  userId: number,
  groupIds: ReadonlyArray<number>,
  transaction: Transaction,
): Promise<Array<number>> => {
  const rows = await OrgSeat.findAll({
    attributes: ['agentId'],
    where: { userId, groupId: [...groupIds] },
    order: [['agentId', 'ASC']],
    transaction,
  });
  return rows.map(({ agentId }) => agentId);
};

/*
 * Runs `write` and answers what it returned with the ids, ascending, of those of `agentIds` whose
 * projects (by hand or through a group) differ after it from before. Read in `transaction`, so the
 * write and both reads see one state. Two queries, O(agents x projects) in memory.
 */
export const trackProjectChanges = async <Result>(
  userId: number,
  agentIds: ReadonlyArray<number>,
  transaction: Transaction,
  write: () => Promise<Result>,
): Promise<{ result: Result; changedAgentIds: Array<number> }> => {
  const before = await agentsProjectIds(userId, agentIds, transaction);
  const result = await write();
  const after = await agentsProjectIds(userId, agentIds, transaction);
  const changedAgentIds = [...agentIds]
    .filter((id) => (before.get(id) ?? []).join() !== (after.get(id) ?? []).join())
    .sort((a, b) => a - b);
  return { result, changedAgentIds };
};

const missingIds = (wanted: ReadonlyArray<number>, found: ReadonlySet<number>): Array<number> =>
  wanted.filter((id) => !found.has(id));

/*
 * PUT /org/groups/projects: links the projects in `add` to every group named, and unlinks those in
 * `remove`, all or nothing. Every group and project named must be the user's, else nothing changes
 * and the refusal names the ids. Answers the groups as they are after, by id, and the ids of the
 * agents whose projects changed (the route reads their rows).
 */
export const setGroupProjects = async (
  userId: number,
  input: unknown,
): Promise<{ groups: Array<OrgGroupView>; changedAgentIds: Array<number> }> => {
  const { groupIds, changes } = v.parse(OrgGroupProjectsRequestSchema, input);
  const { add, remove } = changes.projects;
  return withChartLock(userId, async (transaction) => {
    const groups = await OrgGroup.findAll({
      where: { id: groupIds, userId },
      order: [['id', 'ASC']],
      transaction,
    });
    const missingGroups = missingIds(groupIds, new Set(groups.map(({ id }) => id)));
    if (missingGroups.length > 0) {
      throw new LibraryError(`No such group: ${missingGroups.join(', ')}`, 'notFound');
    }
    const projectIds = [...new Set([...add, ...remove])];
    const owned = new Set(
      (
        await Project.findAll({
          attributes: ['id'],
          where: { id: projectIds, userId },
          transaction,
        })
      ).map(({ id }) => id),
    );
    const missingProjects = missingIds(projectIds, owned);
    if (missingProjects.length > 0) {
      throw new LibraryError(`No such project: ${missingProjects.join(', ')}`, 'notFound');
    }
    const agentIds = await agentIdsInGroups(userId, groupIds, transaction);
    const { changedAgentIds } = await trackProjectChanges(
      userId,
      agentIds,
      transaction,
      async () => {
        if (remove.length > 0) {
          await OrgGroupProject.destroy({
            where: { userId, groupId: groupIds, projectId: remove },
            transaction,
          });
        }
        if (add.length > 0) {
          await OrgGroupProject.bulkCreate(
            groupIds.flatMap((groupId) => add.map((projectId) => ({ groupId, projectId, userId }))),
            { ignoreDuplicates: true, transaction },
          );
        }
      },
    ).catch((error: unknown) => {
      // a project deleted between the check and the write
      throw error instanceof ForeignKeyConstraintError
        ? new LibraryError('No such project', 'notFound')
        : error;
    });
    return { groups: await groupViewsOf(userId, groups, transaction), changedAgentIds };
  });
};
