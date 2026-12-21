import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

interface NoteProjectAttributes {
  noteId: number;
  projectId: number;
  userId: number;
}

export default class NoteProject
  extends Model<NoteProjectAttributes>
  implements NoteProjectAttributes
{
  declare readonly noteId: number;
  declare readonly projectId: number;
  declare readonly userId: number;
}

NoteProject.init(
  {
    noteId: { type: DataTypes.BIGINT, primaryKey: true },
    projectId: { type: DataTypes.BIGINT, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'NoteProject',
    tableName: 'noteProjects',
    timestamps: false,
    sequelize,
  },
);
