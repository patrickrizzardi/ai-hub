import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * When the text an agent's system prompt is built from last changed, on each agent, rule and
 * runbook: `editedAt`. A session's prompt is fixed when it starts (the CLI replays it on every
 * resume), so an item whose editedAt is later than the session's createdAt is one the session
 * never saw (modules/sessions/sessions.ts, a view's `stale`). updatedAt cannot say this: every save moves it, an attach, a
 * role change or a model change included.
 *
 * The count-reset triggers of migrations 16 and 18 already run on exactly the edits that change a
 * measured text, so they stamp editedAt in the same branches, narrowed to what the prompt holds:
 *  - an agent: its definition (its own prompt), the branch that nulls definitionTokens;
 *  - a rule: its name or content (renderRule), the branch that nulls a rule's contentTokens;
 *  - a runbook: its name or description (renderHeader, its line in the runbook index), the branch
 *    that nulls headerTokens. A runbook's body and a rule's description are never sent, so editing
 *    them leaves editedAt alone, though they null a count.
 * A count write (silent, no text change), an attach, a role change and a save that changes no such
 * text leave it alone too.
 *
 * Existing rows start with editedAt = updatedAt, the closest record there is of their last edit. The
 * down migration puts back the triggers of migrations 16 and 18 and drops the columns.
 */

const tables = ['agents', 'rules', 'runbooks'];

const libraryFunction = (stamp: boolean): string =>
  `CREATE OR REPLACE FUNCTION reset_token_counts() RETURNS trigger AS $$
   BEGIN
     IF NEW."name" IS DISTINCT FROM OLD."name"
        OR NEW."description" IS DISTINCT FROM OLD."description" THEN
       NEW."headerTokens" := NULL;${
         stamp
           ? `
       IF TG_TABLE_NAME = 'runbooks' THEN
         NEW."editedAt" := now();
       END IF;`
           : ''
       }
     END IF;
     IF NEW."content" IS DISTINCT FROM OLD."content"
        OR (TG_TABLE_NAME = 'rules' AND NEW."name" IS DISTINCT FROM OLD."name") THEN
       NEW."contentTokens" := NULL;${
         stamp
           ? `
       IF TG_TABLE_NAME = 'rules' THEN
         NEW."editedAt" := now();
       END IF;`
           : ''
       }
     END IF;
     RETURN NEW;
   END;
   $$ LANGUAGE plpgsql`;

const agentFunction = (stamp: boolean): string =>
  `CREATE OR REPLACE FUNCTION reset_agent_token_counts() RETURNS trigger AS $$
   BEGIN
     IF NEW."definition" IS DISTINCT FROM OLD."definition" THEN
       NEW."definitionTokens" := NULL;${stamp ? '\n       NEW."editedAt" := now();' : ''}
     END IF;
     IF NEW."tools" IS DISTINCT FROM OLD."tools" THEN
       NEW."toolsTokens" := NULL;
     END IF;
     RETURN NEW;
   END;
   $$ LANGUAGE plpgsql`;

export const up = async (transaction: Transaction): Promise<void> => {
  for (const table of tables) {
    await sequelize.query(
      `ALTER TABLE "${table}" ADD COLUMN "editedAt" timestamptz NOT NULL DEFAULT now()`,
      { transaction },
    );
    // before the triggers stamp: this update changes no text, so the old triggers leave it be
    await sequelize.query(`UPDATE "${table}" SET "editedAt" = "updatedAt"`, { transaction });
  }
  await sequelize.query(libraryFunction(true), { transaction });
  await sequelize.query(agentFunction(true), { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(libraryFunction(false), { transaction });
  await sequelize.query(agentFunction(false), { transaction });
  for (const table of tables) {
    await sequelize.query(`ALTER TABLE "${table}" DROP COLUMN "editedAt"`, { transaction });
  }
};
