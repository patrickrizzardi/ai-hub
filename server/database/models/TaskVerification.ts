import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { Verdict } from '../../../shared/validation/Board';

// One verifier session the hub launched for a card (migration 82; board/verify.ts). round counts
// the card's finishes that started verification; verdict is null until the session submits one,
// 'none' when it ended without one. leadSessionId and launchText are what a launch that is waiting for
// a place needs to start later (migration 162; null for rows from before it). worktreeBranch is the
// card's branch when the round started, null when the worker had no worktree (migration 165).
export interface TaskVerificationAttributes {
  id: number;
  userId: number;
  taskId: number;
  round: number;
  agentId: number;
  lens: string;
  sessionId: string;
  leadSessionId: string | null;
  launchText: string | null;
  worktreeBranch: string | null;
  verdict: Verdict | 'none' | null;
  findings: Array<string>;
  createdAt: Date;
  decidedAt: Date | null;
}

export default class TaskVerification
  extends Model<
    TaskVerificationAttributes,
    Pick<
      TaskVerificationAttributes,
      'userId' | 'taskId' | 'round' | 'agentId' | 'lens' | 'sessionId'
    > &
      Partial<TaskVerificationAttributes>
  >
  implements TaskVerificationAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly taskId: number;
  declare readonly round: number;
  declare readonly agentId: number;
  declare readonly lens: string;
  declare readonly sessionId: string;
  declare readonly leadSessionId: string | null;
  declare readonly launchText: string | null;
  declare readonly worktreeBranch: string | null;
  declare readonly verdict: Verdict | 'none' | null;
  declare readonly findings: Array<string>;
  declare readonly createdAt: Date;
  declare readonly decidedAt: Date | null;
}

TaskVerification.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    taskId: { type: DataTypes.BIGINT, allowNull: false },
    round: { type: DataTypes.INTEGER, allowNull: false },
    agentId: { type: DataTypes.BIGINT, allowNull: false },
    lens: { type: DataTypes.TEXT, allowNull: false },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    leadSessionId: { type: DataTypes.UUID, allowNull: true },
    launchText: { type: DataTypes.TEXT, allowNull: true },
    worktreeBranch: { type: DataTypes.TEXT, allowNull: true },
    verdict: { type: DataTypes.TEXT, allowNull: true },
    findings: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    decidedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    modelName: 'TaskVerification', // Explicit modelName prevents minification issues in bundled code
    tableName: 'taskVerifications',
    timestamps: false,
    sequelize,
  },
);
