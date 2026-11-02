import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

interface TaskDependencyAttributes {
  taskId: number;
  dependsOnId: number;
  userId: number;
}

// Card taskId waits for card dependsOnId (migration 52); both are the user's own.
export default class TaskDependency
  extends Model<TaskDependencyAttributes>
  implements TaskDependencyAttributes
{
  declare readonly taskId: number;
  declare readonly dependsOnId: number;
  declare readonly userId: number;
}

TaskDependency.init(
  {
    taskId: { type: DataTypes.BIGINT, allowNull: false, primaryKey: true },
    dependsOnId: { type: DataTypes.BIGINT, allowNull: false, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'TaskDependency', // Explicit modelName prevents minification issues in bundled code
    tableName: 'taskDependencies',
    timestamps: false,
    sequelize,
  },
);
