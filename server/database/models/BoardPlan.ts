import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { StoredAar } from '../../../shared/validation/Aar';
import type {
  IntentReading,
  BoardPlanView,
  IntentSource,
  PlanLevel,
  PlanMeasure,
  PlanParagraphs,
  PlanRigor,
  TaskStatus,
} from '../../../shared/validation/Board';

// A plan row on the task board (migrations 52, 61, 82 to 84, 93, 94 and 141; shared/validation/Board.ts).
// Every plan belongs to one of its user's projects (migration 93).
export interface BoardPlanAttributes {
  id: number;
  userId: number;
  projectId: number;
  title: string;
  status: TaskStatus;
  body: string;
  level: PlanLevel | null;
  style: string | null;
  rigor: PlanRigor;
  parentPlanId: number | null;
  lineKey: string | null;
  noParentReason: string | null;
  supersedesPlanId: number | null;
  paragraphs: PlanParagraphs | null;
  intentSource: IntentSource | null;
  intentMessageId: number | null;
  styleFields: Record<string, unknown> | null;
  measures: Array<PlanMeasure>;
  // the plan's own allowed verifier agents (migration 82); null: the org's list applies
  verifierAgentIds: Array<number> | null;
  // the planner's reading of the intent (migration 84), written by the plan's commit only
  intentReading: IntentReading | null;
  // when the hub woke the leader with the after action review (migration 83), set by the hub only
  aarStartedAt: Date | null;
  aarSkippedAt: Date | null;
  // the leader's submitted review (migration 83; board/aar.ts)
  aar: StoredAar | null;
  // the owner's answer to a plan a planning commit gated, and the card that asks them (migration 94;
  // board/planApproval.ts), set by the hub only; null for a plan that is not gated
  approval: BoardPlanView['approval'];
  approvalTaskId: number | null;
  // true once the owner or an agent set the status by hand; a status the hub derived from the plan's
  // cards leaves it false (migration 141; board/planStatus.ts)
  statusByHand: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export default class BoardPlan
  extends Model<
    BoardPlanAttributes,
    Partial<BoardPlanAttributes> & Pick<BoardPlanAttributes, 'userId' | 'projectId' | 'title'>
  >
  implements BoardPlanAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly projectId: number;
  declare readonly title: string;
  declare readonly status: TaskStatus;
  declare readonly body: string;
  declare readonly level: PlanLevel | null;
  declare readonly style: string | null;
  declare readonly rigor: PlanRigor;
  declare readonly parentPlanId: number | null;
  declare readonly lineKey: string | null;
  declare readonly noParentReason: string | null;
  declare readonly supersedesPlanId: number | null;
  declare readonly paragraphs: PlanParagraphs | null;
  declare readonly intentSource: IntentSource | null;
  declare readonly intentMessageId: number | null;
  declare readonly styleFields: Record<string, unknown> | null;
  declare readonly measures: Array<PlanMeasure>;
  declare readonly verifierAgentIds: Array<number> | null;
  declare readonly intentReading: IntentReading | null;
  declare readonly aarStartedAt: Date | null;
  declare readonly aarSkippedAt: Date | null;
  declare readonly aar: StoredAar | null;
  declare readonly approval: BoardPlanView['approval'];
  declare readonly approvalTaskId: number | null;
  declare readonly statusByHand: boolean;
  declare readonly version: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

BoardPlan.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // with userId, a composite key to projects, so it is the user's own; a project with plans
    // cannot be deleted
    projectId: { type: DataTypes.BIGINT, allowNull: false },
    title: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'backlog' },
    body: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
    level: { type: DataTypes.TEXT, allowNull: true },
    style: { type: DataTypes.TEXT, allowNull: true },
    rigor: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'standard' },
    // with userId, composite keys to boardPlans, so each is the user's own plan
    parentPlanId: { type: DataTypes.BIGINT, allowNull: true },
    lineKey: { type: DataTypes.TEXT, allowNull: true },
    noParentReason: { type: DataTypes.TEXT, allowNull: true },
    supersedesPlanId: { type: DataTypes.BIGINT, allowNull: true },
    paragraphs: { type: DataTypes.JSONB, allowNull: true },
    intentSource: { type: DataTypes.TEXT, allowNull: true },
    intentMessageId: { type: DataTypes.BIGINT, allowNull: true },
    styleFields: { type: DataTypes.JSONB, allowNull: true },
    measures: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    verifierAgentIds: { type: DataTypes.ARRAY(DataTypes.BIGINT), allowNull: true },
    intentReading: { type: DataTypes.JSONB, allowNull: true },
    aarStartedAt: { type: DataTypes.DATE, allowNull: true },
    aarSkippedAt: { type: DataTypes.DATE, allowNull: true },
    aar: { type: DataTypes.JSONB, allowNull: true },
    approval: { type: DataTypes.TEXT, allowNull: true },
    // with userId, a composite key to tasks, so it is the user's own card
    approvalTaskId: { type: DataTypes.BIGINT, allowNull: true },
    statusByHand: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'BoardPlan', // Explicit modelName prevents minification issues in bundled code
    tableName: 'boardPlans',
    timestamps: true,
    sequelize,
  },
);
