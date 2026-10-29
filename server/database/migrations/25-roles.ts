import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

// A role (shared/validation/Role.ts): a name a user gives a set of rules and runbooks and the
// agents that should load them. The link tables of migrations 26 to 28 point at it.
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'roles',
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      userId: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      name: { type: DataTypes.STRING, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // Names are unique per user ignoring case ("QA" and "qa" are one role); the stored name keeps the
  // case it was typed in. Leading with userId, the index also serves "a user's roles" and the
  // cascade delete.
  await sequelize.query(
    `CREATE UNIQUE INDEX "roles_userId_lowerName_key" ON "roles" ("userId", lower("name"))`,
    { transaction },
  );
  // Target of the link tables' composite foreign keys; see 3-rules.
  await queryInterface.addConstraint('roles', {
    type: 'unique',
    name: 'roles_id_userId_key',
    fields: ['id', 'userId'],
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('roles', { transaction });
};
