import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  SessionMessageAttributes,
  SessionMessageCreationAttributes,
} from '../../../shared/validation/SessionMessage';

// One SDK transcript entry, stored verbatim for the SDK's sessionStore adapter. load() reads one
// (sessionId, subpath) transcript ordered by id; append() inserts with ON CONFLICT DO NOTHING on
// the (sessionId, subpath, uuid) unique index.
export default class SessionMessage
  extends Model<SessionMessageAttributes, SessionMessageCreationAttributes>
  implements SessionMessageAttributes
{
  declare readonly id: number;
  declare readonly sessionId: string;
  declare readonly subpath: string;
  declare readonly uuid: string | null;
  declare readonly type: string;
  declare readonly payload: Record<string, unknown>;
  declare readonly fromSessionId: string | null;
  declare readonly createdAt: Date;
}

SessionMessage.init(
  {
    id: {
      type: DataTypes.BIGINT,
      autoIncrement: true,
      primaryKey: true,
    },
    sessionId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'sessions', key: 'id' },
      onDelete: 'CASCADE',
    },
    // '' is the main transcript; subagent transcripts use 'subagents/agent-{id}'. The SDK never
    // sends '' as a real subpath, and a NULL here would let duplicates past the unique index.
    subpath: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: '',
    },
    // The entry's own id; titles, tags and mode markers carry none.
    uuid: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    type: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    // The whole entry exactly as the SDK sent it, key order included: resume hands it back to the
    // CLI, which sends a tool call's input to the model as stored, and a reordered one misses the
    // prompt cache. So `json` (the text as written), never `jsonb` (migration 32).
    payload: {
      type: DataTypes.JSON,
      allowNull: false,
    },
    // The session that sent this user message (a dispatch, a report, a question), written by the
    // session store from the hub's note (claude/sessionStore.ts); null for the owner's messages, the
    // hub's own and every other entry. No foreign key: it records who sent the message, and stays
    // when that session is deleted (migration 42).
    fromSessionId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    createdAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    modelName: 'SessionMessage', // Explicit modelName prevents minification issues in bundled code
    tableName: 'sessionMessages',
    timestamps: true,
    updatedAt: false,
    sequelize,
  },
);
