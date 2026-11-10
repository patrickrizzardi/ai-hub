import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { Route } from '../../../shared/planning/route';
import type { SequenceName } from '../../../shared/planning/sequences';
import type { PlanSessionStatus } from '../../../shared/validation/PlanSession';

// One guided planning session (migration 63; shared/validation/PlanSession.ts).
export interface PlanSessionAttributes {
  id: number;
  userId: number;
  agentId: number | null;
  sessionId: string | null;
  planId: number | null;
  taskId: number | null;
  sequence: SequenceName;
  status: PlanSessionStatus;
  routedTo: Route | null;
  // the strategic plan and the line of effort this session plans the child of (migration 91)
  parentPlanId: number | null;
  lineKey: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

type PlanSessionCreation = Partial<PlanSessionAttributes> &
  Pick<PlanSessionAttributes, 'userId' | 'sequence'>;

export default class PlanSession
  extends Model<PlanSessionAttributes, PlanSessionCreation>
  implements PlanSessionAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly agentId: number | null;
  declare readonly sessionId: string | null;
  declare readonly planId: number | null;
  declare readonly taskId: number | null;
  declare readonly sequence: SequenceName;
  declare readonly status: PlanSessionStatus;
  declare readonly routedTo: Route | null;
  declare readonly parentPlanId: number | null;
  declare readonly lineKey: string | null;
  declare readonly version: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

PlanSession.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // with userId, composite keys to agents, sessions, boardPlans and tasks, so each is the user's own
    agentId: { type: DataTypes.BIGINT, allowNull: true },
    sessionId: { type: DataTypes.UUID, allowNull: true },
    planId: { type: DataTypes.BIGINT, allowNull: true },
    taskId: { type: DataTypes.BIGINT, allowNull: true },
    sequence: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'open' },
    routedTo: { type: DataTypes.TEXT, allowNull: true },
    parentPlanId: { type: DataTypes.BIGINT, allowNull: true },
    lineKey: { type: DataTypes.TEXT, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'PlanSession', // Explicit modelName prevents minification issues in bundled code
    tableName: 'planSessions',
    timestamps: true,
    sequelize,
  },
);
