import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'tags',
    {
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      userId: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      name: { type: DataTypes.TEXT, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // One tag per name per user, ignoring case, so "Backend" and "backend" are the same tag.
  // Leading with userId, it also serves "a user's tags" and the cascade delete.
  await sequelize.query(
    'CREATE UNIQUE INDEX "tags_userId_lower_name" ON "tags" ("userId", lower("name"))',
    { transaction },
  );
  // Users enter tags as a comma-separated list, so a stored tag never holds a comma, is never
  // empty, and has no surrounding whitespace. Same rule as TagSchema.
  await sequelize.query(
    `ALTER TABLE "tags" ADD CONSTRAINT "tags_name_check"
     CHECK ("name" ~ '^[^,[:space:]]([^,]*[^,[:space:]])?$')`,
    { transaction },
  );
  // Target of projectTags' composite foreign key; see 3-rules.
  await queryInterface.addConstraint('tags', {
    type: 'unique',
    name: 'tags_id_userId_key',
    fields: ['id', 'userId'],
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('tags', { transaction });
};
