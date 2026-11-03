import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { CheckResult, CheckRunStatus } from '../../../shared/validation/Checks';

// A command check as a run recorded it when it started: the run executes exactly these.
export interface RunCheck {
  checkId: number;
  version: number;
  run: string;
}

// One run of a card's command checks by the hub (migration 66; modules/board/checks.ts,
// modules/checks/).
export interface CheckRunAttributes {
  id: number;
  userId: number;
  taskId: number;
  // the assignee's session the card goes back to when a check fails
  sessionId: string | null;
  // the card's project when the run started, the workspace it checks (null once that project goes)
  projectId: number | null;
  // the card's command checks when the run started, in order
  checks: Array<RunCheck>;
  // the git tree sha of the workspace the run checked
  tree: string | null;
  status: CheckRunStatus;
  results: Array<CheckResult>;
  // why it could not run, for an error run
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export default class CheckRun
  extends Model<
    CheckRunAttributes,
    Partial<CheckRunAttributes> & Pick<CheckRunAttributes, 'userId' | 'taskId'>
  >
  implements CheckRunAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly taskId: number;
  declare readonly sessionId: string | null;
  declare readonly projectId: number | null;
  declare readonly checks: Array<RunCheck>;
  declare readonly tree: string | null;
  declare readonly status: CheckRunStatus;
  declare readonly results: Array<CheckResult>;
  declare readonly error: string | null;
  declare readonly startedAt: Date;
  declare readonly finishedAt: Date | null;
}

CheckRun.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // taskId, sessionId and projectId each pair with userId in a composite key, so they are the
    // user's own
    taskId: { type: DataTypes.BIGINT, allowNull: false },
    sessionId: { type: DataTypes.UUID, allowNull: true },
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    checks: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    tree: { type: DataTypes.TEXT, allowNull: true },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'running' },
    results: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    error: { type: DataTypes.TEXT, allowNull: true },
    startedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    finishedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    modelName: 'CheckRun', // Explicit modelName prevents minification issues in bundled code
    tableName: 'checkRuns',
    timestamps: false,
    sequelize,
  },
);
