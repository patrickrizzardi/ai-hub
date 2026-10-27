import { DataTypes, Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'sessionMessages',
    {
      // Insertion order, which is the order the SDK's load() must return.
      id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
      sessionId: {
        type: DataTypes.UUID,
        allowNull: false,
        references: { model: 'sessions', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      // '' is the main transcript. NOT NULL so the unique index below sees it: NULLs never collide.
      subpath: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
      uuid: { type: DataTypes.TEXT, allowNull: true },
      type: { type: DataTypes.TEXT, allowNull: false },
      payload: { type: DataTypes.JSONB, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // load(): one range scan per transcript, already in order. Also covers the foreign key.
  await queryInterface.addIndex('sessionMessages', ['sessionId', 'subpath', 'id'], { transaction });
  // The SDK treats an entry's uuid as its idempotency key; entries without one are never deduped.
  await queryInterface.addIndex('sessionMessages', ['sessionId', 'subpath', 'uuid'], {
    unique: true,
    where: { uuid: { [Op.ne]: null } },
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('sessionMessages', { transaction });
};
