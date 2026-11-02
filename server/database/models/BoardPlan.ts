import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { TaskStatus } from '../../../shared/validation/Board';

// A light plan row on the task board (migration 51; shared/validation/Board.ts).
export interface BoardPlanAttributes {
  id: number;
  userId: number;
  projectId: number | null;
  title: string;
  status: TaskStatus;
  planFile: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export default class BoardPlan
  extends Model<
    BoardPlanAttributes,
    Partial<BoardPlanAttributes> & Pick<BoardPlanAttributes, 'userId' | 'title'>
  >
  implements BoardPlanAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly projectId: number | null;
  declare readonly title: string;
  declare readonly status: TaskStatus;
  declare readonly planFile: string | null;
  declare readonly version: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

BoardPlan.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // with userId, a composite key to projects, so it is the user's own
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    title: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'backlog' },
    planFile: { type: DataTypes.TEXT, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'BoardPlan', // Explicit modelName prevents minification issues in bundled code
    tableName: 'boardPlans',
    timestamps: true,
    sequelize,
  },
);
