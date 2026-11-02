import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// A worker's own step on a card (migration 52; shared/validation/Board.ts).
export interface TaskTodoAttributes {
  id: number;
  taskId: number;
  userId: number;
  text: string;
  done: boolean;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}

export default class TaskTodo
  extends Model<
    TaskTodoAttributes,
    Partial<TaskTodoAttributes> & Pick<TaskTodoAttributes, 'taskId' | 'userId' | 'text'>
  >
  implements TaskTodoAttributes
{
  declare readonly id: number;
  declare readonly taskId: number;
  declare readonly userId: number;
  declare readonly text: string;
  declare readonly done: boolean;
  declare readonly position: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

TaskTodo.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    taskId: { type: DataTypes.BIGINT, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    text: { type: DataTypes.TEXT, allowNull: false },
    done: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'TaskTodo', // Explicit modelName prevents minification issues in bundled code
    tableName: 'taskTodos',
    timestamps: true,
    sequelize,
  },
);
