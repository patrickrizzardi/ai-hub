import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { ActorKind, BlockedBy, TaskStatus } from '../../../shared/validation/Board';

// One status change of a card, the card's history (migration 52; shared/validation/Board.ts).
export interface TaskEventAttributes {
  id: number;
  taskId: number;
  userId: number;
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus;
  actorKind: ActorKind;
  actorAgentId: number | null;
  actorSessionId: string | null;
  note: string | null;
  // on a move into blocked, who the card waits on (migration 139); null on any other event, and on
  // a move into blocked from before that migration
  blockedBy: BlockedBy | null;
  at: Date;
}

export default class TaskEvent
  extends Model<
    TaskEventAttributes,
    Partial<TaskEventAttributes> &
      Pick<TaskEventAttributes, 'taskId' | 'userId' | 'toStatus' | 'actorKind'>
  >
  implements TaskEventAttributes
{
  declare readonly id: number;
  declare readonly taskId: number;
  declare readonly userId: number;
  declare readonly fromStatus: TaskStatus | null;
  declare readonly toStatus: TaskStatus;
  declare readonly actorKind: ActorKind;
  declare readonly actorAgentId: number | null;
  declare readonly actorSessionId: string | null;
  declare readonly note: string | null;
  declare readonly blockedBy: BlockedBy | null;
  declare readonly at: Date;
}

TaskEvent.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    taskId: { type: DataTypes.BIGINT, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    fromStatus: { type: DataTypes.TEXT, allowNull: true },
    toStatus: { type: DataTypes.TEXT, allowNull: false },
    actorKind: { type: DataTypes.TEXT, allowNull: false },
    actorAgentId: { type: DataTypes.BIGINT, allowNull: true },
    actorSessionId: { type: DataTypes.UUID, allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true },
    blockedBy: { type: DataTypes.TEXT, allowNull: true },
    at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'TaskEvent', // Explicit modelName prevents minification issues in bundled code
    tableName: 'taskEvents',
    timestamps: false,
    sequelize,
  },
);
