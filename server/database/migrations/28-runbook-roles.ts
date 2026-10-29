import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

// A runbook's roles: the agents that have one of them get the runbook.
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'runbookRoles',
    {
      // The composite primary key makes each link unique and serves "a runbook's roles".
      runbookId: { type: DataTypes.BIGINT, primaryKey: true },
      roleId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
    },
    { transaction },
  );
  // Composite foreign keys are raw SQL: Sequelize's addConstraint types only take one referenced
  // column. Both carry userId, so the two rows must belong to the same user: a link across users
  // is rejected by the database itself.
  await sequelize.query(
    `ALTER TABLE "runbookRoles" ADD CONSTRAINT "runbookRoles_runbookId_fkey"
     FOREIGN KEY ("runbookId", "userId") REFERENCES "runbooks" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "runbookRoles" ADD CONSTRAINT "runbookRoles_roleId_fkey"
     FOREIGN KEY ("roleId", "userId") REFERENCES "roles" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the reverse lookup and the cascade delete from roles.
  await queryInterface.addIndex('runbookRoles', ['roleId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('runbookRoles', { transaction });
};
