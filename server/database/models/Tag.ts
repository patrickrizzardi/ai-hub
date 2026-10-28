import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { TagAttributes, TagCreationAttributes } from '../../../shared/validation/Tag';

export default class Tag
  extends Model<TagAttributes, TagCreationAttributes>
  implements TagAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly name: string;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Tag.init(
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
    // Unique per user ignoring case, and never holds a comma: see 11-tags.
    name: {
      type: DataTypes.TEXT,
      allowNull: false,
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
    modelName: 'Tag', // Explicit modelName prevents minification issues in bundled code
    tableName: 'tags',
    timestamps: true,
    sequelize,
  },
);
