import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Agent requests for a toolchain (modules/toolchains/toolchainRequestSpec.ts, the tool
 * toolchain_request): an agent asks the owner to attach one allowed toolchain version to its
 * project, and the owner approves or rejects it from the Inbox. The up widens the kind check of
 * libraryChanges (migration 106's libraryChanges_kind_check) to take 'toolchain', under the same
 * name, and adds libraryChanges_toolchain_create_only: a request is only ever a create (nothing
 * exists before an approval, which writes the project's pick, and targetId is then the project's id).
 * It also makes toolchainRequestOptOuts: the agents the owner switched asking for toolchains off for.
 * A request is on by default for every agent, so the table holds the exception; it is not part of the
 * agent, so an agent's save or write_agent can neither add nor remove a row. The agent must be the
 * user's own, and deleting the agent or the user deletes the row (migration 106's sshRequestOptOuts,
 * for toolchains). The up touches no row.
 *
 * The down drops the table and the new check and narrows the kind check again, which no toolchain request may
 * survive. So it first deletes every request of kind 'toolchain', pending or decided, and says how
 * many in its log. A request is only ever replaced by another one of its kind, so the delete removes
 * no request of another kind. The picks an approved request wrote stay: they are the project's, not
 * the request's. Roll back in this order: deploy the older code first, which neither makes nor
 * shows these requests, then run the down.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project', 'org', 'git', 'sshAccess', 'toolchain')),
       ADD CONSTRAINT "libraryChanges_toolchain_create_only"
         CHECK ("kind" <> 'toolchain' OR "operation" = 'create')`,
    { transaction },
  );
  await sequelize.query(
    `CREATE TABLE "toolchainRequestOptOuts" (
       "agentId" BIGINT PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "toolchainRequestOptOuts_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "toolchainRequestOptOuts_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE
     )`,
    { transaction },
  );
  // the cascade from users
  await sequelize.query(
    'CREATE INDEX "toolchainRequestOptOuts_userId" ON "toolchainRequestOptOuts" ("userId")',
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "toolchainRequestOptOuts"', { transaction });
  await sequelize.query('LOCK TABLE "libraryChanges" IN SHARE ROW EXCLUSIVE MODE', { transaction });
  const removed = await sequelize.query<{ id: number }>(
    `DELETE FROM "libraryChanges" WHERE "kind" = 'toolchain' RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (removed.length > 0) {
    console.log(`Migration 135 down: deleted ${removed.length} toolchain requests`);
  }
  await sequelize.query(
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_toolchain_create_only",
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project', 'org', 'git', 'sshAccess'))`,
    { transaction },
  );
};
