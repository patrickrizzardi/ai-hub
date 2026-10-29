import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Removes what migration 20 added for vector matching of RELEVANCE rules (the `embedding` and
 * `embeddingModel` columns of rules, and the trigger and function that nulled them on an edit):
 * relevance is now decided by a model reading the rules' names and descriptions, and nothing reads
 * the vectors. Written with IF EXISTS so it applies whatever state a database was left in.
 *
 * down puts back exactly what migration 20 made, with every vector null, so rolling back past
 * migration 20 still finds what its own down drops.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TRIGGER IF EXISTS "rules_reset_embedding" ON "rules"', {
    transaction,
  });
  await sequelize.query('DROP FUNCTION IF EXISTS reset_rule_embedding()', { transaction });
  await sequelize.query(
    `ALTER TABLE "rules" DROP COLUMN IF EXISTS "embedding", DROP COLUMN IF EXISTS "embeddingModel"`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "rules" ADD COLUMN "embedding" BYTEA, ADD COLUMN "embeddingModel" TEXT`,
    { transaction },
  );
  await sequelize.query(
    `CREATE FUNCTION reset_rule_embedding() RETURNS trigger AS $$
     BEGIN
       IF NEW."name" IS DISTINCT FROM OLD."name"
          OR NEW."description" IS DISTINCT FROM OLD."description"
          OR NEW."content" IS DISTINCT FROM OLD."content" THEN
         NEW."embedding" := NULL;
         NEW."embeddingModel" := NULL;
       END IF;
       RETURN NEW;
     END;
     $$ LANGUAGE plpgsql`,
    { transaction },
  );
  await sequelize.query(
    `CREATE TRIGGER "rules_reset_embedding" BEFORE UPDATE ON "rules"
     FOR EACH ROW EXECUTE FUNCTION reset_rule_embedding()`,
    { transaction },
  );
};
