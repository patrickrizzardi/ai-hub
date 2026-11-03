import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

interface LessonPlanAttributes {
  lessonId: number;
  planId: number;
  userId: number;
  kind: 'from' | 'applied';
}

// A lesson's link to a plan (migration 61): the one plan it came from, or a plan it was applied in.
export default class LessonPlan
  extends Model<LessonPlanAttributes>
  implements LessonPlanAttributes
{
  declare readonly lessonId: number;
  declare readonly planId: number;
  declare readonly userId: number;
  declare readonly kind: 'from' | 'applied';
}

LessonPlan.init(
  {
    lessonId: { type: DataTypes.BIGINT, allowNull: false, primaryKey: true },
    planId: { type: DataTypes.BIGINT, allowNull: false, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    kind: { type: DataTypes.TEXT, allowNull: false, primaryKey: true },
  },
  {
    modelName: 'LessonPlan', // Explicit modelName prevents minification issues in bundled code
    tableName: 'lessonPlans',
    timestamps: false,
    sequelize,
  },
);
