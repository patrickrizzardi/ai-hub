import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { RuleRoleAttributes } from '../../../shared/validation/RuleRole';

export default class RuleRole extends Model<RuleRoleAttributes> implements RuleRoleAttributes {
  declare readonly ruleId: number;
  declare readonly roleId: number;
  declare readonly userId: number;
}

RuleRole.init(
  {
    ruleId: { type: DataTypes.BIGINT, primaryKey: true },
    roleId: { type: DataTypes.BIGINT, primaryKey: true },
    // The composite foreign keys in the migration make the database reject a link between rows of
    // two users.
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'RuleRole', // Explicit modelName prevents minification issues in bundled code
    tableName: 'ruleRoles',
    timestamps: false,
    sequelize,
  },
);
