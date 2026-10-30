import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The hub tools the session's agent's org chart lines granted it when the session started
 * (sessions.grantedHubTools, modules/org/reach.ts grantedHubTools): a list of hub tool names. Every
 * later turn of the session is served these and no others (modules/sessions/dispatch.ts), the same
 * way it is sent the line context it started with (migration 36), so what the stored text tells
 * the agent it can do and what it is served stay the same when the chart changes. The chart still
 * decides what each call reaches.
 *
 * NOT NULL with an empty list as the default. A session from before this migration was told what
 * its lines allowed by its line context, so the list is filled in from the blocks it stored: a
 * delegate (or answer) block grants the dispatcher's five tools, an ask block ask_agent, a consult
 * block consult_agent. A session with no blocks, a consultant included, gets none.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "sessions" ADD COLUMN "grantedHubTools" JSONB NOT NULL DEFAULT '[]'::jsonb`,
    { transaction },
  );
  await sequelize.query(
    `UPDATE "sessions" AS "s" SET "grantedHubTools" = (
       SELECT COALESCE(jsonb_agg("t"."name" ORDER BY "t"."name"), '[]'::jsonb)
       FROM (VALUES
         ('mcp__hub__agent_status', 'delegate'),
         ('mcp__hub__answer_agent', 'delegate'),
         ('mcp__hub__ask_agent', 'ask'),
         ('mcp__hub__consult_agent', 'consult'),
         ('mcp__hub__dispatch_agent', 'delegate'),
         ('mcp__hub__stop_agent', 'delegate'),
         ('mcp__hub__wait_for_agents', 'delegate')
       ) AS "t"("name", "kind")
       WHERE EXISTS (
         SELECT 1 FROM jsonb_array_elements("s"."lineContext") AS "b"
         WHERE "b"->>'kind' = "t"."kind"
           OR ("t"."kind" = 'delegate' AND "b"->>'kind' = 'answer')
       )
     )
     WHERE "s"."lineContext" <> '[]'::jsonb`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "sessions" DROP COLUMN "grantedHubTools"`, { transaction });
};
