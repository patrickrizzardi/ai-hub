import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AnswerStatus } from '../../../shared/planning/engine';

// One question a guided planning session reached, with its answer and times (migration 63).
export interface PlanAnswerAttributes {
  planSessionId: number;
  userId: number;
  questionKey: string;
  answer: unknown;
  status: AnswerStatus;
  note: string | null;
  answeredAt: Date;
  revisedAt: Date | null;
}

type PlanAnswerCreation = Partial<PlanAnswerAttributes> &
  Pick<PlanAnswerAttributes, 'planSessionId' | 'userId' | 'questionKey' | 'status'>;

export default class PlanAnswer
  extends Model<PlanAnswerAttributes, PlanAnswerCreation>
  implements PlanAnswerAttributes
{
  declare readonly planSessionId: number;
  declare readonly userId: number;
  declare readonly questionKey: string;
  declare readonly answer: unknown;
  declare readonly status: AnswerStatus;
  declare readonly note: string | null;
  declare readonly answeredAt: Date;
  declare readonly revisedAt: Date | null;
}

PlanAnswer.init(
  {
    // with userId, a composite key to planSessions
    planSessionId: { type: DataTypes.BIGINT, allowNull: false, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    questionKey: { type: DataTypes.TEXT, allowNull: false, primaryKey: true },
    answer: { type: DataTypes.JSONB, allowNull: true },
    status: { type: DataTypes.TEXT, allowNull: false },
    note: { type: DataTypes.TEXT, allowNull: true },
    answeredAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    revisedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    modelName: 'PlanAnswer', // Explicit modelName prevents minification issues in bundled code
    tableName: 'planAnswers',
    timestamps: false,
    sequelize,
  },
);
