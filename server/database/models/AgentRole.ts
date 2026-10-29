import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentRoleAttributes } from '../../../shared/validation/AgentRole';

export default class AgentRole extends Model<AgentRoleAttributes> implements AgentRoleAttributes {
  declare readonly agentId: number;
  declare readonly roleId: number;
  declare readonly userId: number;
}

AgentRole.init(
  {
    agentId: { type: DataTypes.BIGINT, primaryKey: true },
    roleId: { type: DataTypes.BIGINT, primaryKey: true },
    // The composite foreign keys in the migration make the database reject a link between rows of
    // two users.
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'AgentRole', // Explicit modelName prevents minification issues in bundled code
    tableName: 'agentRoles',
    timestamps: false,
    sequelize,
  },
);
