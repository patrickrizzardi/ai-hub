import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

const tables = ['rules', 'runbooks'];

// Token counts of what an agent is sent: the header (name and description) and the full content.
// Null means not measured yet. A row's count is only ever as old as the text it was measured on,
// because the trigger below nulls it in the same statement that changes the text; the measuring
// service writes a count back only where the text is still the text it measured.
export const up = async (transaction: Transaction): Promise<void> => {
  for (const table of tables) {
    await queryInterface.addColumn(
      table,
      'headerTokens',
      { type: DataTypes.INTEGER, allowNull: true },
      { transaction },
    );
    await queryInterface.addColumn(
      table,
      'contentTokens',
      { type: DataTypes.INTEGER, allowNull: true },
      { transaction },
    );
  }

  // One function serves both tables: they share the column names it reads and writes.
  await sequelize.query(
    `CREATE FUNCTION reset_token_counts() RETURNS trigger AS $$
     BEGIN
       IF NEW."name" IS DISTINCT FROM OLD."name"
          OR NEW."description" IS DISTINCT FROM OLD."description" THEN
         NEW."headerTokens" := NULL;
       END IF;
       IF NEW."content" IS DISTINCT FROM OLD."content" THEN
         NEW."contentTokens" := NULL;
       END IF;
       RETURN NEW;
     END;
     $$ LANGUAGE plpgsql`,
    { transaction },
  );
  for (const table of tables) {
    await sequelize.query(
      `CREATE TRIGGER "${table}_reset_token_counts" BEFORE UPDATE ON "${table}"
       FOR EACH ROW EXECUTE FUNCTION reset_token_counts()`,
      { transaction },
    );
  }

  // An agent is sent its definition (its own system prompt) and the schemas of its tools.
  await queryInterface.addColumn(
    'agents',
    'definitionTokens',
    { type: DataTypes.INTEGER, allowNull: true },
    { transaction },
  );
  await queryInterface.addColumn(
    'agents',
    'toolsTokens',
    { type: DataTypes.INTEGER, allowNull: true },
    { transaction },
  );
  await sequelize.query(
    `CREATE FUNCTION reset_agent_token_counts() RETURNS trigger AS $$
     BEGIN
       IF NEW."definition" IS DISTINCT FROM OLD."definition" THEN
         NEW."definitionTokens" := NULL;
       END IF;
       IF NEW."tools" IS DISTINCT FROM OLD."tools" THEN
         NEW."toolsTokens" := NULL;
       END IF;
       RETURN NEW;
     END;
     $$ LANGUAGE plpgsql`,
    { transaction },
  );
  await sequelize.query(
    `CREATE TRIGGER "agents_reset_token_counts" BEFORE UPDATE ON "agents"
     FOR EACH ROW EXECUTE FUNCTION reset_agent_token_counts()`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TRIGGER "agents_reset_token_counts" ON "agents"', { transaction });
  await sequelize.query('DROP FUNCTION reset_agent_token_counts()', { transaction });
  await queryInterface.removeColumn('agents', 'toolsTokens', { transaction });
  await queryInterface.removeColumn('agents', 'definitionTokens', { transaction });
  for (const table of tables) {
    await sequelize.query(`DROP TRIGGER "${table}_reset_token_counts" ON "${table}"`, {
      transaction,
    });
  }
  await sequelize.query('DROP FUNCTION reset_token_counts()', { transaction });
  for (const table of tables) {
    await queryInterface.removeColumn(table, 'contentTokens', { transaction });
    await queryInterface.removeColumn(table, 'headerTokens', { transaction });
  }
};
