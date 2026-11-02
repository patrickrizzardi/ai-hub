import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The task board (shared/validation/Board.ts, modules/board/): boardPlans (title, status and a
 * markdown body; plans live in the database, never as files), tasks, taskDependencies,
 * taskTodos, taskEvents, taskWatches and boardGrants, plus agents.defaultWatch, agents.boardScope
 * and hubSettings.taskDependencyGate.
 *
 * Every row is owned by a user and every key to another owned row carries userId (the (id, userId)
 * keys of migrations 5, 12, 19 and this one), so a card can only name its own user's project, plan,
 * agent, session and dependencies. Deleting a project, plan, agent or session nulls only that
 * column of a card; deleting the user deletes everything; deleting a card deletes its todos,
 * dependencies and events.
 *
 * What the database refuses on its own: a status, blockedBy, trigger kind, actor kind, watch kind,
 * default watch, board scope or gate outside its list; a blocked card without blockedBy and
 * blockedReason, or any other card with them; an accepted session on a card that is not inProgress;
 * trigger text, a trigger card or a fired time on a card with no trigger kind, or a trigger card on
 * a text trigger; a dependency of a card on itself.
 *
 * triggerTaskId has no NOT NULL check for a cardDone trigger: its key nulls the column when the
 * card it waits for is deleted, and that delete must not be refused. The board module requires the
 * card when it writes the trigger.
 *
 * taskWatches.targetId points at a task or a plan by targetKind, so it has no foreign key: a watch
 * on a card that is gone wakes nobody. The watcher's session cascades.
 *
 * boardGrants is keyed on (userId, agentId, status): a row lets that agent move cards out of that
 * status.
 *
 * Indexes serve the board read ("userId", "projectId"), the cascades from projects, plans, agents,
 * sessions and the dependency and trigger cards, and the history list. The down drops the tables
 * and the three columns; nothing else is touched.
 */

const STATUSES = `'backlog', 'queued', 'inProgress', 'needsReview', 'inReview', 'blocked', 'parked', 'done', 'cancelled'`;

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "boardPlans" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT,
       "title" TEXT NOT NULL,
       "status" TEXT NOT NULL DEFAULT 'backlog',
       "body" TEXT NOT NULL DEFAULT '',
       "version" INTEGER NOT NULL DEFAULT 1,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "boardPlans_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "boardPlans_status_check" CHECK ("status" IN (${STATUSES})),
       CONSTRAINT "boardPlans_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "boardPlans_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE SET NULL ("projectId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "boardPlans_userId_projectId" ON "boardPlans" ("userId", "projectId")`,
  );
  await run(transaction, `CREATE INDEX "boardPlans_projectId" ON "boardPlans" ("projectId")`);

  await run(
    transaction,
    `CREATE TABLE "tasks" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT,
       "planId" BIGINT,
       "title" TEXT NOT NULL,
       "notes" TEXT NOT NULL DEFAULT '',
       "status" TEXT NOT NULL DEFAULT 'backlog',
       "statusChangedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "assignedAgentId" BIGINT,
       "acceptedSessionId" UUID,
       "exitTest" TEXT,
       "links" TEXT[] NOT NULL DEFAULT '{}',
       "blockedBy" TEXT,
       "blockedReason" TEXT,
       "triggerKind" TEXT,
       "triggerText" TEXT,
       "triggerTaskId" BIGINT,
       "triggerFiredAt" TIMESTAMP WITH TIME ZONE,
       "dependencyFlag" BOOLEAN NOT NULL DEFAULT false,
       "version" INTEGER NOT NULL DEFAULT 1,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "tasks_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "tasks_status_check" CHECK ("status" IN (${STATUSES})),
       CONSTRAINT "tasks_blockedBy_check" CHECK ("blockedBy" IN ('lead', 'patrick')),
       CONSTRAINT "tasks_triggerKind_check" CHECK ("triggerKind" IN ('text', 'cardDone')),
       CONSTRAINT "tasks_blocked_fields" CHECK (
         ("status" = 'blocked') = ("blockedBy" IS NOT NULL AND "blockedReason" IS NOT NULL)
         AND ("status" = 'blocked' OR ("blockedBy" IS NULL AND "blockedReason" IS NULL))),
       CONSTRAINT "tasks_accepted_in_progress" CHECK (
         "acceptedSessionId" IS NULL OR "status" = 'inProgress'),
       CONSTRAINT "tasks_trigger_fields" CHECK (
         "triggerKind" IS NOT NULL
         OR ("triggerText" IS NULL AND "triggerTaskId" IS NULL AND "triggerFiredAt" IS NULL)),
       CONSTRAINT "tasks_trigger_task" CHECK (
         "triggerTaskId" IS NULL OR "triggerKind" = 'cardDone'),
       CONSTRAINT "tasks_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "tasks_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE SET NULL ("projectId") ON UPDATE CASCADE,
       CONSTRAINT "tasks_plan_fkey" FOREIGN KEY ("planId", "userId")
         REFERENCES "boardPlans" ("id", "userId") ON DELETE SET NULL ("planId") ON UPDATE CASCADE,
       CONSTRAINT "tasks_agent_fkey" FOREIGN KEY ("assignedAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("assignedAgentId") ON UPDATE CASCADE,
       CONSTRAINT "tasks_session_fkey" FOREIGN KEY ("acceptedSessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("acceptedSessionId") ON UPDATE CASCADE,
       CONSTRAINT "tasks_trigger_task_fkey" FOREIGN KEY ("triggerTaskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE SET NULL ("triggerTaskId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "tasks_userId_projectId_status" ON "tasks" ("userId", "projectId", "status")`,
  );
  await run(transaction, `CREATE INDEX "tasks_projectId" ON "tasks" ("projectId")`);
  await run(transaction, `CREATE INDEX "tasks_planId" ON "tasks" ("planId")`);
  await run(transaction, `CREATE INDEX "tasks_assignedAgentId" ON "tasks" ("assignedAgentId")`);
  await run(transaction, `CREATE INDEX "tasks_acceptedSessionId" ON "tasks" ("acceptedSessionId")`);
  await run(
    transaction,
    `CREATE INDEX "tasks_triggerTaskId" ON "tasks" ("triggerTaskId") WHERE "triggerTaskId" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE TABLE "taskDependencies" (
       "taskId" BIGINT NOT NULL,
       "dependsOnId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       PRIMARY KEY ("taskId", "dependsOnId"),
       CONSTRAINT "taskDependencies_differ" CHECK ("taskId" <> "dependsOnId"),
       CONSTRAINT "taskDependencies_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "taskDependencies_dependsOn_fkey" FOREIGN KEY ("dependsOnId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "taskDependencies_dependsOnId" ON "taskDependencies" ("dependsOnId")`,
  );
  await run(transaction, `CREATE INDEX "taskDependencies_userId" ON "taskDependencies" ("userId")`);

  await run(
    transaction,
    `CREATE TABLE "taskTodos" (
       "id" BIGSERIAL PRIMARY KEY,
       "taskId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "text" TEXT NOT NULL,
       "done" BOOLEAN NOT NULL DEFAULT false,
       "position" INTEGER NOT NULL DEFAULT 0,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "taskTodos_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "taskTodos_taskId_position" ON "taskTodos" ("taskId", "position")`,
  );
  await run(transaction, `CREATE INDEX "taskTodos_userId" ON "taskTodos" ("userId")`);

  await run(
    transaction,
    `CREATE TABLE "taskEvents" (
       "id" BIGSERIAL PRIMARY KEY,
       "taskId" BIGINT NOT NULL,
       "userId" BIGINT NOT NULL,
       "fromStatus" TEXT,
       "toStatus" TEXT NOT NULL,
       "actorKind" TEXT NOT NULL,
       "actorAgentId" BIGINT,
       "actorSessionId" UUID,
       "note" TEXT,
       "at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "taskEvents_fromStatus_check" CHECK ("fromStatus" IN (${STATUSES})),
       CONSTRAINT "taskEvents_toStatus_check" CHECK ("toStatus" IN (${STATUSES})),
       CONSTRAINT "taskEvents_actorKind_check" CHECK ("actorKind" IN ('owner', 'agent', 'hub')),
       CONSTRAINT "taskEvents_task_fkey" FOREIGN KEY ("taskId", "userId")
         REFERENCES "tasks" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "taskEvents_agent_fkey" FOREIGN KEY ("actorAgentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("actorAgentId") ON UPDATE CASCADE,
       CONSTRAINT "taskEvents_session_fkey" FOREIGN KEY ("actorSessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("actorSessionId") ON UPDATE CASCADE
     )`,
  );
  await run(transaction, `CREATE INDEX "taskEvents_taskId_at" ON "taskEvents" ("taskId", "at")`);
  await run(transaction, `CREATE INDEX "taskEvents_userId" ON "taskEvents" ("userId")`);
  await run(transaction, `CREATE INDEX "taskEvents_actorAgentId" ON "taskEvents" ("actorAgentId")`);
  await run(
    transaction,
    `CREATE INDEX "taskEvents_actorSessionId" ON "taskEvents" ("actorSessionId")`,
  );

  await run(
    transaction,
    `CREATE TABLE "taskWatches" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "watcherSessionId" UUID NOT NULL,
       "targetKind" TEXT NOT NULL,
       "targetId" BIGINT NOT NULL,
       CONSTRAINT "taskWatches_targetKind_check" CHECK ("targetKind" IN ('task', 'plan')),
       CONSTRAINT "taskWatches_unique" UNIQUE ("watcherSessionId", "targetKind", "targetId"),
       CONSTRAINT "taskWatches_session_fkey" FOREIGN KEY ("watcherSessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "taskWatches_target" ON "taskWatches" ("targetKind", "targetId")`,
  );
  await run(transaction, `CREATE INDEX "taskWatches_userId" ON "taskWatches" ("userId")`);

  await run(
    transaction,
    `CREATE TABLE "boardGrants" (
       "userId" BIGINT NOT NULL,
       "agentId" BIGINT NOT NULL,
       "status" TEXT NOT NULL,
       PRIMARY KEY ("userId", "agentId", "status"),
       CONSTRAINT "boardGrants_status_check" CHECK ("status" IN (${STATUSES})),
       CONSTRAINT "boardGrants_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  await run(transaction, `CREATE INDEX "boardGrants_agentId" ON "boardGrants" ("agentId")`);

  await run(
    transaction,
    `ALTER TABLE "agents"
       ADD COLUMN "defaultWatch" TEXT NOT NULL DEFAULT 'task',
       ADD COLUMN "boardScope" TEXT NOT NULL DEFAULT 'reach',
       ADD CONSTRAINT "agents_defaultWatch_check" CHECK ("defaultWatch" IN ('task', 'plan')),
       ADD CONSTRAINT "agents_boardScope_check" CHECK ("boardScope" IN ('reach', 'all'))`,
  );
  await run(
    transaction,
    `ALTER TABLE "hubSettings"
       ADD COLUMN "taskDependencyGate" TEXT,
       ADD CONSTRAINT "hubSettings_taskDependencyGate_check"
         CHECK ("taskDependencyGate" IN ('done', 'inReview', 'needsReview'))`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `ALTER TABLE "hubSettings" DROP COLUMN "taskDependencyGate"`);
  await run(
    transaction,
    `ALTER TABLE "agents" DROP COLUMN "defaultWatch", DROP COLUMN "boardScope"`,
  );
  for (const table of [
    'boardGrants',
    'taskWatches',
    'taskEvents',
    'taskTodos',
    'taskDependencies',
    'tasks',
    'boardPlans',
  ]) {
    await run(transaction, `DROP TABLE "${table}"`);
  }
};
