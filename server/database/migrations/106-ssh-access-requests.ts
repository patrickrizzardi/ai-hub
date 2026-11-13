import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Agent requests for SSH access (modules/hostAccess/sshRequestSpec.ts, modules/sessions/
 * sshAccessRequests.ts): an agent asks for the `ssh` tool for some hours, and the owner approves
 * or rejects it from the chat or the Inbox. Three changes; the up changes no existing row.
 *
 *  - libraryChanges: a request is a library change of kind 'sshAccess', which is only ever a create
 *    (libraryChanges_sshAccess_create_only: nothing exists before an approval, which writes the
 *    agent's SSH access layer, and targetId is then that layer's id). A request the owner switched
 *    off for the agent, or switched SSH off under, is 'withdrawn' (its decidedAt set, a restore
 *    makes it pending again with none), so the status check takes the new word under its name.
 *    `inChat` is true while a request waits only in the chat of the session that asked, whose tool
 *    call is waiting for the owner's answer: the Inbox does not list it, and it becomes false when
 *    the wait ends (decided, unanswered, or the run ended). Only a pending request can be in chat
 *    (libraryChanges_inChat_check).
 *  - hostCommands: the log also holds the access events of a request (requested, replaced,
 *    approved, rejected, withdrawn, refused): `eventKind` names one, `requestId` is the request
 *    it is about (null once the request is gone, as the log outlives it), `accessHours` the
 *    hours the request asked for (null with an event: no time limit). An event is not a command: its
 *    row is done and has no probe, command, exit code or output (hostCommands_event_shape), and
 *    "what a row says" widens to take an event, so hostCommands_what_check is redefined.
 *  - sshRequestOptOuts: the agents the owner switched "Can ask for SSH access" off for. A request
 *    is on by default for every agent, so the table holds the exception; it is not part of the
 *    agent, so an agent's save or write_agent can neither add nor remove a row. The agent must be
 *    the user's own, and deleting the agent or the user deletes the row.
 *
 * The down deletes what the old code cannot hold: every access event of the log (an event is no
 * command), then every request of kind 'sshAccess', pending or decided, saying how many of each in
 * its log. A request is only ever replaced by another one of its kind, so the delete removes no
 * request of another kind. The layers an approved request wrote stay: they are the owner's grants,
 * ended or live, of migration 105's table. Roll back in this order: deploy the older code first,
 * which neither makes nor shows these requests, then run the down.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const EVENT_KINDS = `('requested', 'replaced', 'approved', 'rejected', 'withdrawn', 'refused')`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project', 'org', 'git', 'sshAccess')),
       ADD CONSTRAINT "libraryChanges_sshAccess_create_only"
         CHECK ("kind" <> 'sshAccess' OR "operation" = 'create'),
       DROP CONSTRAINT "libraryChanges_status_check",
       ADD CONSTRAINT "libraryChanges_status_check"
         CHECK ("status" IN ('pending', 'approved', 'rejected', 'replaced', 'withdrawn')),
       ADD COLUMN "inChat" BOOLEAN NOT NULL DEFAULT false,
       ADD CONSTRAINT "libraryChanges_inChat_check"
         CHECK (NOT "inChat" OR ("kind" = 'sshAccess' AND "status" = 'pending'))`,
  );

  await run(
    transaction,
    `ALTER TABLE "hostCommands"
       ADD COLUMN "eventKind" TEXT,
       ADD COLUMN "requestId" BIGINT,
       ADD COLUMN "accessHours" INTEGER,
       DROP CONSTRAINT "hostCommands_what_check",
       ADD CONSTRAINT "hostCommands_what_check"
         CHECK ("eventKind" IS NOT NULL OR "probe" IS NOT NULL OR "command" IS NOT NULL),
       ADD CONSTRAINT "hostCommands_eventKind_check"
         CHECK ("eventKind" IS NULL OR "eventKind" IN ${EVENT_KINDS}),
       ADD CONSTRAINT "hostCommands_accessHours_check"
         CHECK ("accessHours" IS NULL OR "accessHours" BETWEEN 1 AND 720),
       ADD CONSTRAINT "hostCommands_event_shape" CHECK (
         ("eventKind" IS NOT NULL
            AND "status" = 'done' AND NOT "detached" AND "probe" IS NULL AND "command" IS NULL
            AND "exitCode" IS NULL AND "output" IS NULL AND NOT "truncated")
         OR ("eventKind" IS NULL AND "requestId" IS NULL AND "accessHours" IS NULL)),
       ADD CONSTRAINT "hostCommands_request_fkey" FOREIGN KEY ("requestId", "userId")
         REFERENCES "libraryChanges" ("id", "userId") ON DELETE SET NULL ("requestId") ON UPDATE CASCADE`,
  );
  // the SET NULL when a request goes (only a user's delete removes one)
  await run(transaction, 'CREATE INDEX "hostCommands_requestId" ON "hostCommands" ("requestId")');

  await run(
    transaction,
    `CREATE TABLE "sshRequestOptOuts" (
       "agentId" BIGINT PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "sshRequestOptOuts_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sshRequestOptOuts_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // the cascade from users
  await run(
    transaction,
    'CREATE INDEX "sshRequestOptOuts_userId" ON "sshRequestOptOuts" ("userId")',
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "sshRequestOptOuts"');

  await run(transaction, 'LOCK TABLE "hostCommands" IN SHARE ROW EXCLUSIVE MODE');
  const events = await sequelize.query<{ id: number }>(
    `DELETE FROM "hostCommands" WHERE "eventKind" IS NOT NULL RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (events.length > 0) {
    console.log(`Migration 106 down: deleted ${events.length} access events from the command log`);
  }
  await run(transaction, 'DROP INDEX "hostCommands_requestId"');
  await run(
    transaction,
    `ALTER TABLE "hostCommands"
       DROP CONSTRAINT "hostCommands_request_fkey",
       DROP CONSTRAINT "hostCommands_event_shape",
       DROP CONSTRAINT "hostCommands_accessHours_check",
       DROP CONSTRAINT "hostCommands_eventKind_check",
       DROP CONSTRAINT "hostCommands_what_check",
       ADD CONSTRAINT "hostCommands_what_check" CHECK ("probe" IS NOT NULL OR "command" IS NOT NULL),
       DROP COLUMN "accessHours",
       DROP COLUMN "requestId",
       DROP COLUMN "eventKind"`,
  );

  await run(transaction, 'LOCK TABLE "libraryChanges" IN SHARE ROW EXCLUSIVE MODE');
  const requests = await sequelize.query<{ id: number }>(
    `DELETE FROM "libraryChanges" WHERE "kind" = 'sshAccess' RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (requests.length > 0) {
    console.log(`Migration 106 down: deleted ${requests.length} SSH access requests`);
  }
  await run(
    transaction,
    `ALTER TABLE "libraryChanges"
       DROP CONSTRAINT "libraryChanges_inChat_check",
       DROP COLUMN "inChat",
       DROP CONSTRAINT "libraryChanges_status_check",
       ADD CONSTRAINT "libraryChanges_status_check"
         CHECK ("status" IN ('pending', 'approved', 'rejected', 'replaced')),
       DROP CONSTRAINT "libraryChanges_sshAccess_create_only",
       DROP CONSTRAINT "libraryChanges_kind_check",
       ADD CONSTRAINT "libraryChanges_kind_check"
         CHECK ("kind" IN ('agent', 'rule', 'runbook', 'role', 'project', 'org', 'git'))`,
  );
};
