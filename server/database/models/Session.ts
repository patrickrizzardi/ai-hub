import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { HubToolName } from '../../../shared/validation/Claude';
import type { LineContextBlock } from '../../../shared/validation/ContextBreakdown';
import type {
  SessionAttributes,
  SessionCreationAttributes,
  SessionMode,
} from '../../../shared/validation/Session';

export default class Session
  extends Model<SessionAttributes, SessionCreationAttributes>
  implements SessionAttributes
{
  declare readonly id: string;
  declare readonly accountId: number;
  declare readonly userId: number | null;
  declare readonly agentId: number | null;
  declare readonly projectId: number | null;
  declare readonly title: string | null;
  declare readonly parentSessionId: string | null;
  declare readonly contextTokens: number | null;
  declare readonly contextWindow: number | null;
  declare readonly lineContext: Array<LineContextBlock>;
  declare readonly grantedHubTools: Array<HubToolName>;
  declare readonly mode: SessionMode;
  declare readonly paused: boolean;
  declare readonly handedOver: boolean;
  declare readonly noProject: boolean;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Session.init(
  {
    // The SDK's session id, supplied on create; never generated here.
    id: {
      type: DataTypes.UUID,
      primaryKey: true,
    },
    accountId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'accounts', key: 'id' },
      onDelete: 'CASCADE',
    },
    // The owner, the agent and the project (migration 17). Composite foreign keys in the database
    // tie the account, the agent and the project to this user; deleting the agent or the project
    // nulls its column and keeps the session.
    userId: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    agentId: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    projectId: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    title: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // The dispatching session (migration 23): same user, enforced by a composite foreign key.
    parentSessionId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    // Written after every finished response from the SDK's context reading; null until the first.
    contextTokens: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    contextWindow: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // What the hub injected about the agent's org chart lines when the session started (migration
    // 36), written once with the row.
    lineContext: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    // The hub tools the agent was granted when the session started (migration 38; by its org chart
    // lines, or by attaching), written once with the row.
    grantedHubTools: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    // work, consult or brief (migrations 37 and 39, shared/validation/Session.ts), written with the
    // row; an approved back brief turns brief to work (sessions/dispatch.ts).
    mode: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: 'work',
    },
    // Set while the session is paused (migration 43, sessions/pause.ts); a view reads its `pause`
    // from it and never shows it as it is.
    paused: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // Set while the owner has handed the session to the session its parent names (migration 44,
    // sessions/handover.ts); a view reads its `handedTo` from it and never shows it as it is.
    handedOver: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // True for a session its owner started with no project (migration 45, sessions/dispatch.ts),
    // written once with the row.
    noProject: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    createdAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
    // Bumped on every finished response, so it doubles as last-active.
    updatedAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    modelName: 'Session', // Explicit modelName prevents minification issues in bundled code
    tableName: 'sessions',
    timestamps: true,
    sequelize,
  },
);
