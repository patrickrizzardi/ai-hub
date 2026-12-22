import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'sessions',
    'contextNudgedLevel',
    { type: DataTypes.INTEGER, allowNull: true },
    { transaction },
  );
  await queryInterface.addColumn(
    'hubSettings',
    'contextNudgeLevels',
    { type: DataTypes.ARRAY(DataTypes.INTEGER), allowNull: true },
    { transaction },
  );
  await queryInterface.addColumn(
    'hubSettings',
    'contextNudgeEveryTokens',
    { type: DataTypes.INTEGER, allowNull: true },
    { transaction },
  );
  await sequelize.query(
    `UPDATE "hubSettings" SET "contextNudgeLevels" = CASE
       WHEN "contextNudgeTokens" = 0 THEN ARRAY[]::integer[]
       WHEN "contextNudgeTokens" < 500000 THEN ARRAY["contextNudgeTokens", 500000]
       ELSE ARRAY["contextNudgeTokens"] END
     WHERE "contextNudgeTokens" IS NOT NULL`,
    { transaction },
  );
  await queryInterface.removeColumn('hubSettings', 'contextNudgeTokens', { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.addColumn(
    'hubSettings',
    'contextNudgeTokens',
    { type: DataTypes.INTEGER, allowNull: true },
    { transaction },
  );
  await sequelize.query(
    `UPDATE "hubSettings" SET "contextNudgeTokens" = coalesce("contextNudgeLevels"[1], 0)
     WHERE "contextNudgeLevels" IS NOT NULL`,
    { transaction },
  );
  await queryInterface.removeColumn('hubSettings', 'contextNudgeEveryTokens', { transaction });
  await queryInterface.removeColumn('hubSettings', 'contextNudgeLevels', { transaction });
  await queryInterface.removeColumn('sessions', 'contextNudgedLevel', { transaction });
};
