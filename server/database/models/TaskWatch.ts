import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// A session watching a card or a plan, woken by its status changes (migration 52; written and read
// by modules/board/watches.ts).
export interface TaskWatchAttributes {
  id: number;
  userId: number;
  watcherSessionId: string;
  targetKind: 'task' | 'plan';
  targetId: number;
}

export default class TaskWatch
  extends Model<TaskWatchAttributes, Omit<TaskWatchAttributes, 'id'>>
  implements TaskWatchAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly watcherSessionId: string;
  declare readonly targetKind: 'task' | 'plan';
  declare readonly targetId: number;
}

TaskWatch.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    watcherSessionId: { type: DataTypes.UUID, allowNull: false },
    targetKind: { type: DataTypes.TEXT, allowNull: false },
    targetId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'TaskWatch', // Explicit modelName prevents minification issues in bundled code
    tableName: 'taskWatches',
    timestamps: false,
    sequelize,
  },
);
