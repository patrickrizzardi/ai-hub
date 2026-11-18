import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * The branch a project's hub rule changes are collected on while its pull request is open
 * (migration 112, modules/rulesSync/). No row: the next change starts a new branch. Only
 * modules/rulesSync writes it.
 */
export interface RuleSyncProjectAttributes {
  projectId: number;
  userId: number;
  branch: string;
  // null between the branch's push and the pull request's creation
  prNumber: number | null;
  createdAt: Date;
  updatedAt: Date;
}

type RuleSyncProjectCreationAttributes = Pick<
  RuleSyncProjectAttributes,
  'projectId' | 'userId' | 'branch'
> &
  Partial<RuleSyncProjectAttributes>;

export default class RuleSyncProject
  extends Model<RuleSyncProjectAttributes, RuleSyncProjectCreationAttributes>
  implements RuleSyncProjectAttributes
{
  declare readonly projectId: number;
  declare readonly userId: number;
  declare readonly branch: string;
  declare readonly prNumber: number | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

RuleSyncProject.init(
  {
    projectId: { type: DataTypes.BIGINT, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    branch: { type: DataTypes.TEXT, allowNull: false },
    prNumber: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  { modelName: 'RuleSyncProject', tableName: 'ruleSyncProjects', timestamps: true, sequelize },
);
