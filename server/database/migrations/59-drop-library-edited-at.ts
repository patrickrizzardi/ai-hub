import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Drops the `editedAt` columns of agents, rules and runbooks (migration 41) and puts back the
 * count-reset triggers' functions without the stamp. editedAt said when the text an agent's prompt
 * is built from last changed, and one reader used it: a session's `stale` flag, which compared it
 * with the session's start. Nothing is stale any more: a message carries what changed since the
 * session's last one (modules/claude/context/libraryNote.ts), found by comparing the text itself.
 * The columns held no data of their own, only the time of the last edit.
 *
 * The functions are redefined before the columns go, so no trigger writes a column that is gone.
 * The down migration adds the columns back with every row's editedAt set to its updatedAt, the
 * closest record there is of its last edit (as migration 41 did), and puts the stamping functions
 * back.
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
  await sequelize.query(libraryFunction(false), { transaction });
  await sequelize.query(agentFunction(false), { transaction });
  for (const table of tables) {
    await sequelize.query(`ALTER TABLE "${table}" DROP COLUMN "editedAt"`, { transaction });
  }
};

export const down = async (transaction: Transaction): Promise<void> => {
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
