import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// A project a note applies to (migration 174).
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
    // The composite foreign keys in the migration make the database reject a link between rows of
    // two users.
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'NoteProject', // Explicit modelName prevents minification issues in bundled code
    tableName: 'noteProjects',
    timestamps: false,
    sequelize,
  },
);
