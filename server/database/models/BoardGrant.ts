import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { TaskStatus } from '../../../shared/validation/Board';

// A grant letting an agent move cards out of one status (migration 52).
export interface BoardGrantAttributes {
  userId: number;
  agentId: number;
  status: TaskStatus;
}

export default class BoardGrant
  extends Model<BoardGrantAttributes, BoardGrantAttributes>
  implements BoardGrantAttributes
{
  declare readonly userId: number;
  declare readonly agentId: number;
  declare readonly status: TaskStatus;
}

BoardGrant.init(
  {
    userId: { type: DataTypes.BIGINT, allowNull: false, primaryKey: true },
    agentId: { type: DataTypes.BIGINT, allowNull: false, primaryKey: true },
    status: { type: DataTypes.TEXT, allowNull: false, primaryKey: true },
  },
  {
    modelName: 'BoardGrant', // Explicit modelName prevents minification issues in bundled code
    tableName: 'boardGrants',
    timestamps: false,
    sequelize,
  },
);
