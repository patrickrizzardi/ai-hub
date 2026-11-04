import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { ActorKind } from '../../../shared/validation/Board';
import type { CheckKind } from '../../../shared/validation/Checks';

// One acceptance check of a card (migration 66; shared/validation/Board.ts, modules/board/checks.ts).
export interface TaskCheckAttributes {
  id: number;
  userId: number;
  taskId: number;
  kind: CheckKind;
  // the shell command, for a command check
  run: string | null;
  // what the owner looks at, for a human check
  what: string | null;
  setByKind: ActorKind;
  setByAgentId: number | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export default class TaskCheck
  extends Model<
    TaskCheckAttributes,
    Partial<TaskCheckAttributes> &
      Pick<TaskCheckAttributes, 'userId' | 'taskId' | 'kind' | 'setByKind'>
  >
  implements TaskCheckAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly taskId: number;
  declare readonly kind: CheckKind;
  declare readonly run: string | null;
  declare readonly what: string | null;
  declare readonly setByKind: ActorKind;
  declare readonly setByAgentId: number | null;
  declare readonly version: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

TaskCheck.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // taskId and setByAgentId each pair with userId in a composite key, so they are the user's own
    taskId: { type: DataTypes.BIGINT, allowNull: false },
    kind: { type: DataTypes.TEXT, allowNull: false },
    run: { type: DataTypes.TEXT, allowNull: true },
    what: { type: DataTypes.TEXT, allowNull: true },
    setByKind: { type: DataTypes.TEXT, allowNull: false },
    setByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'TaskCheck', // Explicit modelName prevents minification issues in bundled code
    tableName: 'taskChecks',
    timestamps: true,
    sequelize,
  },
);
