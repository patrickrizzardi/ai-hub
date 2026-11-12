import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// A role a 'role' note is shared with (migration 97).
interface NoteRoleAttributes {
  noteId: number;
  roleId: number;
  userId: number;
}

export default class NoteRole extends Model<NoteRoleAttributes> implements NoteRoleAttributes {
  declare readonly noteId: number;
  declare readonly roleId: number;
  declare readonly userId: number;
}

NoteRole.init(
  {
    noteId: { type: DataTypes.BIGINT, primaryKey: true },
    roleId: { type: DataTypes.BIGINT, primaryKey: true },
    // The composite foreign keys in the migration make the database reject a link between rows of
    // two users.
    userId: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    modelName: 'NoteRole', // Explicit modelName prevents minification issues in bundled code
    tableName: 'noteRoles',
    timestamps: false,
    sequelize,
  },
);
