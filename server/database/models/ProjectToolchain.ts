import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * A project's pick of one allowed toolchain version (migration 80). The database refuses a pick of
 * a version that is not on the toolchain's allowed list; the project's delete takes its picks.
 */
export interface ProjectToolchainAttributes {
  projectId: number;
  toolchain: string;
  version: string;
  createdAt: Date;
}

export default class ProjectToolchain
  extends Model<ProjectToolchainAttributes, Partial<ProjectToolchainAttributes>>
  implements ProjectToolchainAttributes
{
  declare readonly projectId: number;
  declare readonly toolchain: string;
  declare readonly version: string;
  declare readonly createdAt: Date;
}

ProjectToolchain.init(
  {
    projectId: { type: DataTypes.BIGINT, primaryKey: true },
    toolchain: { type: DataTypes.TEXT, primaryKey: true },
    version: { type: DataTypes.TEXT, primaryKey: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ProjectToolchain', // Explicit modelName prevents minification issues in bundled code
    tableName: 'projectToolchains',
    timestamps: true,
    updatedAt: false,
    sequelize,
  },
);
