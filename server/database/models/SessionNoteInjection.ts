import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// A RELEVANCE note a session has already been sent (migration 97), one row per session and note.
interface SessionNoteInjectionAttributes {
  sessionId: string;
  noteId: number;
  userId: number;
  createdAt: Date;
}

export default class SessionNoteInjection
  extends Model<
    SessionNoteInjectionAttributes,
    Pick<SessionNoteInjectionAttributes, 'sessionId' | 'noteId' | 'userId'>
  >
  implements SessionNoteInjectionAttributes
{
  declare readonly sessionId: string;
  declare readonly noteId: number;
  declare readonly userId: number;
  declare readonly createdAt: Date;
}

SessionNoteInjection.init(
  {
    sessionId: { type: DataTypes.UUID, primaryKey: true },
    noteId: { type: DataTypes.BIGINT, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'SessionNoteInjection', // Explicit modelName prevents minification issues in bundled code
    tableName: 'sessionNoteInjections',
    timestamps: true,
    updatedAt: false,
    sequelize,
  },
);
