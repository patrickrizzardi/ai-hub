import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import {
  DEFAULT_GIT_APPROVALS,
  DEFAULT_VERIFY_FAIL_LIMIT,
} from '../../../shared/validation/Project';
import type {
  GitApprovals,
  ProjectAttributes,
  ProjectCreationAttributes,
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
  declare readonly gitApprovals: GitApprovals;
  declare readonly verifyFailLimit: number | null;
  declare readonly hubCheckout: boolean;
  declare readonly pinPosition: number | null;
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
    // which gated git actions wait for the owner, one switch each (migration 79; the database
    // checks the shape)
    gitApprovals: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: () => ({ ...DEFAULT_GIT_APPROVALS }),
    },
    verifyFailLimit: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: DEFAULT_VERIFY_FAIL_LIMIT,
    },
    // true once the shared folder is the hub's read-only checkout of its hub repository
    // (migration 74; modules/worktrees/shared.ts)
    hubCheckout: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    pinPosition: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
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
