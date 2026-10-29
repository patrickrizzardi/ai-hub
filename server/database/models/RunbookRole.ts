import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { RunbookRoleAttributes } from '../../../shared/validation/RunbookRole';

export default class RunbookRole
  extends Model<RunbookRoleAttributes>
  implements RunbookRoleAttributes
{
  declare readonly runbookId: number;
  declare readonly roleId: number;
  declare readonly userId: number;
}

RunbookRole.init(
  {
    runbookId: { type: DataTypes.BIGINT, primaryKey: true },
    roleId: { type: DataTypes.BIGINT, primaryKey: true },
    // The composite foreign keys in the migration make the database reject a link between rows of
    // two users.
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'RunbookRole', // Explicit modelName prevents minification issues in bundled code
    tableName: 'runbookRoles',
    timestamps: false,
    sequelize,
  },
);
