import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { ProjectTagAttributes } from '../../../shared/validation/ProjectTag';

export default class ProjectTag
  extends Model<ProjectTagAttributes>
  implements ProjectTagAttributes
{
  declare readonly projectId: number;
  declare readonly tagId: number;
  declare readonly userId: number;
}

ProjectTag.init(
  {
    projectId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'projects', key: 'id' },
      onDelete: 'CASCADE',
    },
    tagId: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      references: { model: 'tags', key: 'id' },
      onDelete: 'CASCADE',
    },
    // The composite foreign keys (projectId, userId) and (tagId, userId) in the migration make the
    // database reject a link between one user's project and another user's tag.
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
    },
  },
  {
    modelName: 'ProjectTag', // Explicit modelName prevents minification issues in bundled code
    tableName: 'projectTags',
    timestamps: false,
    sequelize,
  },
);
