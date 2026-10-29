import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * The vectors RELEVANCE rules are matched with (library/ruleEmbeddings.ts, relevance/embedder.ts).
 * `embedding` holds a rule's vectors as raw little-endian 32-bit floats, one vector after another
 * when the rule is long enough to be cut into chunks; `embeddingModel` names the recipe they were
 * made with (EMBEDDING_RECIPE), so a rule whose vectors came from another model or text recipe is
 * known to need embedding again. Both are null until the background step has embedded the rule,
 * which is where every rule starts, existing RELEVANCE rules included.
 *
 * The trigger nulls both in the same statement that changes the text they were made from (name,
 * description or content), the way migration 16 nulls a token count, so a stored vector is never
 * older than the text it describes and no writer has to say so. A separate function from migration
 * 16's: runbooks have no such columns.
 *
 * The columns are deliberately not in the Rule model (database/models/Rules.ts): a rule row is
 * what the API returns, and 1.5 KB of vector per chunk belongs in no response and no list query.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'rules',
    'embedding',
    { type: DataTypes.BLOB, allowNull: true },
    { transaction },
  );
  await queryInterface.addColumn(
    'rules',
    'embeddingModel',
    { type: DataTypes.TEXT, allowNull: true },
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

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TRIGGER "rules_reset_embedding" ON "rules"', { transaction });
  await sequelize.query('DROP FUNCTION reset_rule_embedding()', { transaction });
  await queryInterface.removeColumn('rules', 'embeddingModel', { transaction });
  await queryInterface.removeColumn('rules', 'embedding', { transaction });
};
