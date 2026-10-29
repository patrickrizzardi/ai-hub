import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A rule's contentTokens is now the count of the rule as it is sent, its name heading and its
 * content (renderRule, shared/utils/libraryText.ts), not of the content alone. So the trigger of
 * migration 16 also nulls a rule's contentTokens when its name changes, and every rule's existing
 * count, measured on the content alone, is nulled for the count worker to measure again. Runbooks
 * keep their content count on the body alone and are left as they were.
 */

const resetFunction = (ruleNameNullsContent: boolean): string =>
  `CREATE OR REPLACE FUNCTION reset_token_counts() RETURNS trigger AS $$
   BEGIN
     IF NEW."name" IS DISTINCT FROM OLD."name"
        OR NEW."description" IS DISTINCT FROM OLD."description" THEN
       NEW."headerTokens" := NULL;
     END IF;
     IF NEW."content" IS DISTINCT FROM OLD."content"${
       ruleNameNullsContent
         ? `
        OR (TG_TABLE_NAME = 'rules' AND NEW."name" IS DISTINCT FROM OLD."name")`
         : ''
     } THEN
       NEW."contentTokens" := NULL;
     END IF;
     RETURN NEW;
   END;
   $$ LANGUAGE plpgsql`;

// The rules' counts are measured on a different text on each side of this migration, so both
// directions null them; the worker of that version measures them again.
const forgetRuleContentCounts = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('UPDATE "rules" SET "contentTokens" = NULL', { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(resetFunction(true), { transaction });
  await forgetRuleContentCounts(transaction);
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(resetFunction(false), { transaction });
  await forgetRuleContentCounts(transaction);
};
