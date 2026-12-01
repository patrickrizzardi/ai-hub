import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { ScheduleInput } from '../../../shared/validation/Scheduler';

// A scheduled job (migration 142, server/modules/scheduler, shared/validation/Scheduler.ts).
interface ScheduledJobAttributes {
  id: number;
  userId: number;
  name: string;
  agentId: number;
  projectId: number | null;
  brief: string;
  enabled: boolean;
  schedule: ScheduleInput;
  timeZone: string;
  nextRunAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

type ScheduledJobCreationAttributes = Pick<
  ScheduledJobAttributes,
  'userId' | 'name' | 'agentId' | 'projectId' | 'brief' | 'schedule' | 'timeZone'
> &
  Partial<ScheduledJobAttributes>;

export default class ScheduledJob
  extends Model<ScheduledJobAttributes, ScheduledJobCreationAttributes>
  implements ScheduledJobAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly name: string;
  declare readonly agentId: number;
  declare readonly projectId: number | null;
  declare readonly brief: string;
  declare readonly enabled: boolean;
  declare readonly schedule: ScheduleInput;
  declare readonly timeZone: string;
  declare readonly nextRunAt: Date | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

ScheduledJob.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    // the composite keys of migration 142 make the agent and project the user's own
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
    },
    name: { type: DataTypes.TEXT, allowNull: false },
    agentId: { type: DataTypes.BIGINT, allowNull: false },
    // null: the run has no project
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    brief: { type: DataTypes.TEXT, allowNull: false },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    schedule: { type: DataTypes.JSONB, allowNull: false },
    timeZone: { type: DataTypes.TEXT, allowNull: false },
    // null while off, and for a once job that has fired
    nextRunAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ScheduledJob', // Explicit modelName prevents minification issues in bundled code
    tableName: 'scheduledJobs',
    timestamps: true,
    sequelize,
  },
);
