import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// A project's own always-on note budget in tokens (migration 97); no row means the hub-wide budget.
interface ProjectNoteBudgetAttributes {
  projectId: number;
  userId: number;
  tokens: number;
  updatedAt: Date;
}

export default class ProjectNoteBudget
  extends Model<
    ProjectNoteBudgetAttributes,
    Pick<ProjectNoteBudgetAttributes, 'projectId' | 'userId' | 'tokens'>
  >
  implements ProjectNoteBudgetAttributes
{
  declare readonly projectId: number;
  declare readonly userId: number;
  declare readonly tokens: number;
  declare readonly updatedAt: Date;
}

ProjectNoteBudget.init(
  {
    projectId: { type: DataTypes.BIGINT, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    tokens: { type: DataTypes.INTEGER, allowNull: false },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ProjectNoteBudget', // Explicit modelName prevents minification issues in bundled code
    tableName: 'projectNoteBudgets',
    timestamps: true,
    createdAt: false,
    sequelize,
  },
);
