import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { TaskBackbrief } from '../../../shared/validation/Backbrief';
import type { BlockedBy, TaskStatus, TriggerKind } from '../../../shared/validation/Board';

// A card on the task board (migrations 52, 54, 64, 66, 67 and 68; shared/validation/Board.ts).
export interface TaskAttributes {
  id: number;
  userId: number;
  projectId: number | null;
  planId: number | null;
  title: string;
  notes: string;
  status: TaskStatus;
  statusChangedAt: Date;
  assignedAgentId: number | null;
  acceptedSessionId: string | null;
  exitTest: string | null;
  links: Array<string>;
  blockedBy: BlockedBy | null;
  blockedReason: string | null;
  triggerKind: TriggerKind | null;
  triggerText: string | null;
  triggerTaskId: number | null;
  triggerAt: Date | null;
  triggerPath: string | null;
  triggerSinceSha: string | null;
  triggerFiredAt: Date | null;
  dependencyFlag: boolean;
  // a planned card waiting in the backlog for its dependencies (migration 64)
  queueWhenReady: boolean;
  // carries out a plan's hard-to-undo item, or a lead marked it so (migration 66): a passing run
  // still waits on the owner's approval
  highRisk: boolean;
  highRiskReason: string | null;
  // the planning session that filed this card for its leader (migration 67), set by the hub only
  planSessionId: number | null;
  // the latest backbrief its worker accepted it with (migration 68), set by the hub only
  backbrief: TaskBackbrief | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export default class Task
  extends Model<TaskAttributes, Partial<TaskAttributes> & Pick<TaskAttributes, 'userId' | 'title'>>
  implements TaskAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly projectId: number | null;
  declare readonly planId: number | null;
  declare readonly title: string;
  declare readonly notes: string;
  declare readonly status: TaskStatus;
  declare readonly statusChangedAt: Date;
  declare readonly assignedAgentId: number | null;
  declare readonly acceptedSessionId: string | null;
  declare readonly exitTest: string | null;
  declare readonly links: Array<string>;
  declare readonly blockedBy: BlockedBy | null;
  declare readonly blockedReason: string | null;
  declare readonly triggerKind: TriggerKind | null;
  declare readonly triggerText: string | null;
  declare readonly triggerTaskId: number | null;
  declare readonly triggerAt: Date | null;
  declare readonly triggerPath: string | null;
  declare readonly triggerSinceSha: string | null;
  declare readonly triggerFiredAt: Date | null;
  declare readonly dependencyFlag: boolean;
  declare readonly queueWhenReady: boolean;
  declare readonly highRisk: boolean;
  declare readonly highRiskReason: string | null;
  declare readonly planSessionId: number | null;
  declare readonly backbrief: TaskBackbrief | null;
  declare readonly version: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Task.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // projectId, planId, assignedAgentId, acceptedSessionId and triggerTaskId each pair with userId
    // in a composite key, so they are the user's own
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    planId: { type: DataTypes.BIGINT, allowNull: true },
    title: { type: DataTypes.TEXT, allowNull: false },
    notes: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'backlog' },
    statusChangedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    assignedAgentId: { type: DataTypes.BIGINT, allowNull: true },
    acceptedSessionId: { type: DataTypes.UUID, allowNull: true },
    exitTest: { type: DataTypes.TEXT, allowNull: true },
    links: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
    blockedBy: { type: DataTypes.TEXT, allowNull: true },
    blockedReason: { type: DataTypes.TEXT, allowNull: true },
    triggerKind: { type: DataTypes.TEXT, allowNull: true },
    triggerText: { type: DataTypes.TEXT, allowNull: true },
    triggerTaskId: { type: DataTypes.BIGINT, allowNull: true },
    triggerAt: { type: DataTypes.DATE, allowNull: true },
    triggerPath: { type: DataTypes.TEXT, allowNull: true },
    triggerSinceSha: { type: DataTypes.TEXT, allowNull: true },
    triggerFiredAt: { type: DataTypes.DATE, allowNull: true },
    dependencyFlag: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    queueWhenReady: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    highRisk: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    highRiskReason: { type: DataTypes.TEXT, allowNull: true },
    planSessionId: { type: DataTypes.BIGINT, allowNull: true },
    backbrief: { type: DataTypes.JSONB, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'Task', // Explicit modelName prevents minification issues in bundled code
    tableName: 'tasks',
    timestamps: true,
    sequelize,
  },
);
