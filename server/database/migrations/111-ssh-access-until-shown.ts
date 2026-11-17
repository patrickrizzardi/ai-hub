import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * What the owner reads about an SSH access request, kept whole so a card- or plan-timed access is
 * never shown as one with no time limit.
 *
 * hostCommands gains `accessUntil` (the SshUntil of an access event: hours, none, task or plan),
 * `accessLevel` (observe or admin) and `accessAskedUntil` (what the agent asked for when the owner
 * edited it on approval, the event's accessUntil being what was granted). All three stay null on a
 * command (hostCommands_event_shape). An event written before this migration takes accessUntil and
 * accessLevel from its request's stored `proposed` while that request exists; when the request is gone
 * it takes accessUntil from accessHours (hours) and no level, and stays null when accessHours is null
 * too (no limit and a card or plan were logged alike, so it cannot be told). accessHours is kept: it is
 * accessUntil's hours.
 *
 * A stored request's `atRequest` snapshots (the agent's standing access when it asked) gain `until`
 * and `level` beside kind and expiresAt. They are recovered from the agent's sshAccess row of that kind
 * that was live when the request was made (rows are never deleted but with the agent, so this holds
 * the grant the snapshot saw). A snapshot of no access gets null for both; one whose grant is gone
 * gets null for both too, which is not "no time limit": expiresAt is all that is then known.
 *
 * The down takes the three columns and the snapshot fields away, and `grantedUntil` (what an owner's
 * edited approval granted, stored in a request's `proposed`); an access an edited approval wrote
 * stays as written.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

// An sshAccess row (alias "grant") as the SshUntil JSON the API says
const untilJson = `CASE "grant"."until"
  WHEN 'hours' THEN jsonb_build_object('kind', 'hours', 'hours', "grant"."hours")
  WHEN 'task' THEN jsonb_build_object('kind', 'task', 'taskId', "grant"."taskId")
  WHEN 'plan' THEN jsonb_build_object('kind', 'plan', 'planId', "grant"."planId")
  ELSE jsonb_build_object('kind', 'none') END`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `ALTER TABLE "hostCommands"
       ADD COLUMN "accessUntil" JSONB,
       ADD COLUMN "accessLevel" TEXT,
       ADD COLUMN "accessAskedUntil" JSONB,
       ADD CONSTRAINT "hostCommands_accessLevel_check"
         CHECK ("accessLevel" IS NULL OR "accessLevel" IN ('observe', 'admin')),
       ADD CONSTRAINT "hostCommands_accessAskedUntil_check"
         CHECK ("accessAskedUntil" IS NULL OR "accessUntil" IS NOT NULL),
       DROP CONSTRAINT "hostCommands_event_shape",
       ADD CONSTRAINT "hostCommands_event_shape" CHECK (
         ("eventKind" IS NOT NULL
            AND "status" = 'done' AND NOT "detached" AND "probe" IS NULL AND "command" IS NULL
            AND "exitCode" IS NULL AND "output" IS NULL AND NOT "truncated")
         OR ("eventKind" IS NULL AND "requestId" IS NULL AND "accessHours" IS NULL
            AND "accessUntil" IS NULL AND "accessLevel" IS NULL AND "accessAskedUntil" IS NULL))`,
  );
  // an event whose request still exists: what the request asked for
  await run(
    transaction,
    `UPDATE "hostCommands" AS event
        SET "accessUntil" = request."proposed"->'until', "accessLevel" = request."proposed"->>'level'
       FROM "libraryChanges" AS request
      WHERE event."eventKind" IS NOT NULL AND request."id" = event."requestId"
        AND request."userId" = event."userId"`,
  );
  // an event whose request is gone: its hours, when it has them
  await run(
    transaction,
    `UPDATE "hostCommands"
        SET "accessUntil" = jsonb_build_object('kind', 'hours', 'hours', "accessHours")
      WHERE "eventKind" IS NOT NULL AND "accessUntil" IS NULL AND "accessHours" IS NOT NULL`,
  );

  // the snapshots of a stored request
  for (const slot of ['effective', 'base']) {
    await run(
      transaction,
      `UPDATE "libraryChanges" AS request
          SET "proposed" = jsonb_set(request."proposed", '{atRequest,${slot}}',
                request."proposed"#>'{atRequest,${slot}}' || COALESCE(
                  (SELECT jsonb_build_object('until', ${untilJson}, 'level', "grant"."level")
                     FROM "sshAccess" AS "grant"
                    WHERE "grant"."userId" = request."userId"
                      AND "grant"."agentId" = (request."proposed"->>'agentId')::bigint
                      AND "grant"."kind" = request."proposed"#>>'{atRequest,${slot},kind}'
                      AND "grant"."createdAt" <= request."createdAt"
                      AND ("grant"."revokedAt" IS NULL OR "grant"."revokedAt" > request."createdAt")
                      AND ("grant"."expiresAt" IS NULL OR "grant"."expiresAt" > request."createdAt")
                    ORDER BY "grant"."id" DESC
                    LIMIT 1),
                  '{"until": null, "level": null}'::jsonb))
        WHERE request."kind" = 'sshAccess'`,
    );
  }
};

export const down = async (transaction: Transaction): Promise<void> => {
  for (const slot of ['effective', 'base']) {
    await run(
      transaction,
      `UPDATE "libraryChanges"
          SET "proposed" = jsonb_set("proposed", '{atRequest,${slot}}',
                ("proposed"#>'{atRequest,${slot}}') - 'until'::text - 'level'::text)
        WHERE "kind" = 'sshAccess'`,
    );
  }
  await run(
    transaction,
    `UPDATE "libraryChanges" SET "proposed" = "proposed" - 'grantedUntil'::text WHERE "kind" = 'sshAccess'`,
  );
  await run(
    transaction,
    `ALTER TABLE "hostCommands"
       DROP CONSTRAINT "hostCommands_event_shape",
       ADD CONSTRAINT "hostCommands_event_shape" CHECK (
         ("eventKind" IS NOT NULL
            AND "status" = 'done' AND NOT "detached" AND "probe" IS NULL AND "command" IS NULL
            AND "exitCode" IS NULL AND "output" IS NULL AND NOT "truncated")
         OR ("eventKind" IS NULL AND "requestId" IS NULL AND "accessHours" IS NULL)),
       DROP CONSTRAINT "hostCommands_accessAskedUntil_check",
       DROP CONSTRAINT "hostCommands_accessLevel_check",
       DROP COLUMN "accessAskedUntil",
       DROP COLUMN "accessLevel",
       DROP COLUMN "accessUntil"`,
  );
};
