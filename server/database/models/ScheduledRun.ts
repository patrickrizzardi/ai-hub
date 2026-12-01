import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  ScheduledInboxState,
  ScheduledOutcome,
  ScheduledRunStatus,
} from '../../../shared/validation/Scheduler';

// One run of a scheduled job (migration 142, server/modules/scheduler).
interface ScheduledRunAttributes {
  id: number;
  // null once the job is deleted: the run stays in History with its own copy of the names
  jobId: number | null;
  userId: number;
  jobName: string;
  agentName: string;
  projectName: string | null;
  dueAt: Date;
  manual: boolean;
  status: ScheduledRunStatus;
  startedAt: Date | null;
  sessionId: string | null;
  settledAt: Date | null;
  outcome: ScheduledOutcome | null;
  assumptions: Array<string>;
  reply: string | null;
  error: string | null;
  agentCount: number | null;
  totalTokens: number | null;
  costMicros: number | null;
  peakContextTokens: number | null;
  peakContextWindow: number | null;
  peakContextAgentName: string | null;
  blockedByRunId: number | null;
  inboxState: ScheduledInboxState | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ScheduledRunCreationAttributes = Pick<
  ScheduledRunAttributes,
  'jobId' | 'userId' | 'jobName' | 'agentName' | 'projectName' | 'dueAt' | 'status'
> &
  Partial<ScheduledRunAttributes>;

export default class ScheduledRun
  extends Model<ScheduledRunAttributes, ScheduledRunCreationAttributes>
  implements ScheduledRunAttributes
{
  declare readonly id: number;
  declare readonly jobId: number | null;
  declare readonly userId: number;
  declare readonly jobName: string;
  declare readonly agentName: string;
  declare readonly projectName: string | null;
  declare readonly dueAt: Date;
  declare readonly manual: boolean;
  declare readonly status: ScheduledRunStatus;
  declare readonly startedAt: Date | null;
  declare readonly sessionId: string | null;
  declare readonly settledAt: Date | null;
  declare readonly outcome: ScheduledOutcome | null;
  declare readonly assumptions: Array<string>;
  declare readonly reply: string | null;
  declare readonly error: string | null;
  declare readonly agentCount: number | null;
  declare readonly totalTokens: number | null;
  declare readonly costMicros: number | null;
  declare readonly peakContextTokens: number | null;
  declare readonly peakContextWindow: number | null;
  declare readonly peakContextAgentName: string | null;
  declare readonly blockedByRunId: number | null;
  declare readonly inboxState: ScheduledInboxState | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

ScheduledRun.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    // with userId, a composite key to scheduledJobs, set null when the job is deleted (migration 142)
    jobId: { type: DataTypes.BIGINT, allowNull: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // the job's names when the run was made (refreshed when the job is deleted)
    jobName: { type: DataTypes.TEXT, allowNull: false },
    agentName: { type: DataTypes.TEXT, allowNull: false },
    projectName: { type: DataTypes.TEXT, allowNull: true },
    dueAt: { type: DataTypes.DATE, allowNull: false },
    manual: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status: { type: DataTypes.TEXT, allowNull: false },
    startedAt: { type: DataTypes.DATE, allowNull: true },
    sessionId: { type: DataTypes.UUID, allowNull: true },
    settledAt: { type: DataTypes.DATE, allowNull: true },
    outcome: { type: DataTypes.TEXT, allowNull: true },
    assumptions: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    reply: { type: DataTypes.TEXT, allowNull: true },
    error: { type: DataTypes.TEXT, allowNull: true },
    agentCount: { type: DataTypes.INTEGER, allowNull: true },
    totalTokens: { type: DataTypes.BIGINT, allowNull: true },
    costMicros: { type: DataTypes.BIGINT, allowNull: true },
    peakContextTokens: { type: DataTypes.INTEGER, allowNull: true },
    peakContextWindow: { type: DataTypes.INTEGER, allowNull: true },
    peakContextAgentName: { type: DataTypes.TEXT, allowNull: true },
    blockedByRunId: { type: DataTypes.BIGINT, allowNull: true },
    inboxState: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ScheduledRun', // Explicit modelName prevents minification issues in bundled code
    tableName: 'scheduledRuns',
    timestamps: true,
    sequelize,
  },
);
