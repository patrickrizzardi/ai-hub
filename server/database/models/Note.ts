import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { NoteAttributes, NoteCreationAttributes } from '../../../shared/validation/Note';

export default class Note
  extends Model<NoteAttributes, NoteCreationAttributes>
  implements NoteAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly agentId: number;
  declare readonly projectId: number | null;
  declare readonly title: string;
  declare readonly readWhen: string;
  declare readonly body: string;
  declare readonly share: NoteAttributes['share'];
  declare readonly trigger: NoteAttributes['trigger'];
  declare readonly expiresAt: Date | null;
  declare readonly lastConfirmedAt: Date;
  declare readonly archivedAt: Date | null;
  declare readonly lastEditedByKind: NoteAttributes['lastEditedByKind'];
  declare readonly lastEditedByAgentId: number | null;
  declare readonly archivedByKind: NoteAttributes['archivedByKind'];
  declare readonly archivedByAgentId: number | null;
  declare readonly archiveReason: string | null;
  declare readonly version: number;
  declare readonly headerTokens: number | null;
  declare readonly contentTokens: number | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Note.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    // The composite keys in migration 97 carry userId, so a note can only name its own user's
    // agent and project.
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
    },
    agentId: { type: DataTypes.BIGINT, allowNull: false },
    // null for a global note
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    title: { type: DataTypes.TEXT, allowNull: false },
    readWhen: { type: DataTypes.TEXT, allowNull: false },
    body: { type: DataTypes.TEXT, allowNull: false },
    share: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'none' },
    trigger: { type: DataTypes.TEXT, allowNull: false },
    expiresAt: { type: DataTypes.DATE, allowNull: true },
    lastConfirmedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    archivedAt: { type: DataTypes.DATE, allowNull: true },
    // who wrote the note last, who archived it and why (migration 139; notes/notes.ts)
    lastEditedByKind: { type: DataTypes.TEXT, allowNull: true },
    lastEditedByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    archivedByKind: { type: DataTypes.TEXT, allowNull: true },
    archivedByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    archiveReason: { type: DataTypes.TEXT, allowNull: true },
    // raised by the notes module on every write (notes/notes.ts)
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    // Null until measured; the database nulls them when their text changes (migration 97).
    headerTokens: { type: DataTypes.INTEGER, allowNull: true },
    contentTokens: { type: DataTypes.INTEGER, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'Note', // Explicit modelName prevents minification issues in bundled code
    tableName: 'notes',
    timestamps: true,
    sequelize,
  },
);
