import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Org group to project links (shared/validation/Org.ts): a project linked to a group can be used by
 * every agent whose seat is in that group, now and later (server/modules/projects/agentAccess.ts),
 * in addition to the agent's own agentProjects links.
 *
 *  - orgGroupProjects: one row per (group, project), keyed by both. Both composite foreign keys
 *    carry userId, so a group and a project of different users cannot be linked, and deleting the
 *    group or the project deletes its links; the seats, the agents and the other projects are
 *    not touched.
 *
 * The up changes no row that exists: no group starts with a project, so no agent gains access.
 * The down drops the table and with it every link; the access it gave goes, which only removes
 * permissions, and the agents' own links stay.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "orgGroupProjects" (
       "groupId" BIGINT NOT NULL,
       "projectId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "orgGroupProjects_pkey" PRIMARY KEY ("groupId", "projectId"),
       CONSTRAINT "orgGroupProjects_group_fkey"
         FOREIGN KEY ("groupId", "userId") REFERENCES "orgGroups" ("id", "userId")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "orgGroupProjects_project_fkey"
         FOREIGN KEY ("projectId", "userId") REFERENCES "projects" ("id", "userId")
         ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  // Serves "the groups linked to a project" and the project key's cascade delete.
  await sequelize.query(
    `CREATE INDEX "orgGroupProjects_projectId" ON "orgGroupProjects" ("projectId")`,
    {
      transaction,
    },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "orgGroupProjects"', { transaction });
};
