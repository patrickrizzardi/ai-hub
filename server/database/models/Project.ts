import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  ProjectAttributes,
  ProjectCreationAttributes,
  ProjectGitApproval,
} from '../../../shared/validation/Project';

export default class Project
  extends Model<ProjectAttributes, ProjectCreationAttributes>
  implements ProjectAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly accountId: number | null;
  declare readonly name: string;
  declare readonly description: string;
  declare readonly githubUrl: string | null;
  declare readonly workspacePath: string | null;
  declare readonly status: ProjectAttributes['status'];
  declare readonly failure: string | null;
  declare readonly gitApproval: ProjectGitApproval;
  declare readonly hubCheckout: boolean;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Project.init(
  {
    id: {
      type: DataTypes.BIGINT,
      autoIncrement: true,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
    },
    // The foreign key is (accountId, userId) -> accounts, so it only accepts the owner's own
    // account, and deleting that account sets this to NULL: see 12-projects.
    accountId: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    // one line, '' for none (migration 55)
    description: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: '',
    },
    // At least one of githubUrl and workspacePath is set; the database enforces it.
    githubUrl: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    workspacePath: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // 'cloning' until the clone finishes; the database checks the values and that `failure` is set
    // exactly when the status is 'failed' (migration 31).
    status: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'ready',
    },
    failure: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // 'ask' or 'auto' (migration 71): whether gated git actions wait for the owner
    gitApproval: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: 'ask',
    },
    // true once the shared folder is the hub's read-only checkout of its hub repository
    // (migration 74; modules/worktrees/shared.ts)
    hubCheckout: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    createdAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
    updatedAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    modelName: 'Project', // Explicit modelName prevents minification issues in bundled code
    tableName: 'projects',
    timestamps: true,
    sequelize,
  },
);
