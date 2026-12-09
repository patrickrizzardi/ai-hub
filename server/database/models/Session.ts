import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { HubToolName } from '../../../shared/validation/Claude';
import type { LineContextBlock } from '../../../shared/validation/ContextBreakdown';
import type {
  LibraryItem,
  OwnerReply,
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
  declare readonly pinnedAccountId: number | null;
  declare readonly userId: number | null;
  declare readonly agentId: number | null;
  declare readonly projectId: number | null;
  declare readonly title: string | null;
  declare readonly parentSessionId: string | null;
  declare readonly sentForTaskId: number | null;
  declare readonly contextTokens: number | null;
  declare readonly contextWindow: number | null;
  declare readonly lineContext: Array<LineContextBlock>;
  declare readonly grantedHubTools: Array<HubToolName>;
  declare readonly deliveredLibrary: Array<LibraryItem> | null;
  declare readonly mode: SessionMode;
  declare readonly paused: boolean;
  declare readonly pausedBy: string | null;
  declare readonly ownerHold: boolean;
  declare readonly agentHold: boolean;
  declare readonly pausedByAgentId: number | null;
  declare readonly holdStopped: boolean;
  declare readonly handedOver: boolean;
  declare readonly noProject: boolean;
  declare readonly retired: boolean;
  declare readonly replacedBySessionId: string | null;
  declare readonly replacesSessionId: string | null;
  declare readonly originalBrief: string | null;
  declare readonly contextNudgedAt: Date | null;
  declare readonly ownerReply: OwnerReply | null;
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
    // The account the owner pinned the session to, which it and every session below it run on
    // (migration 70, sessions/account.ts); null follows its ancestors and its project.
    pinnedAccountId: {
      type: DataTypes.BIGINT,
      allowNull: true,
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
    // The card the session was dispatched for (migration 116): the one card it sees besides its
    // agent's own (board/visibility.ts). Same user, enforced by a composite foreign key.
    sentForTaskId: {
      type: DataTypes.BIGINT,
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
    // What the hub last told the agent of its org chart lines (migration 36): written with the row
    // when the session starts, and again whenever a message finds the chart's text changed.
    lineContext: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    // The hub tools the agent was last served (migration 38; by its org chart lines, or by
    // attaching): written with the row when the session starts, and again whenever a message finds
    // the grant changed.
    grantedHubTools: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    // What the agent was last told of its library, as items with a hash of each one's text
    // (migration 58, sessions/libraryDelivery.ts); null until a session from before it gets a
    // message.
    deliveredLibrary: {
      type: DataTypes.JSONB,
      allowNull: true,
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
    // The session whose pause_agent cascade holds this one (migration 119, sessions/pause.ts); null
    // while the session is paused on its own, and while it is not paused. A view never shows it.
    pausedBy: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    // Who holds the session (migration 126, sessions/pause.ts): the owner's hold, an agent's hold, the
    // agent that set it, and whether a Stop set it. `paused` is true while either hold stands. A
    // view reads its `hold` from them and never shows them as they are.
    ownerHold: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    agentHold: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    pausedByAgentId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    holdStopped: {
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
    // True while the owner has set the session aside (migration 60, sessions/sessionEdit.ts); the
    // next message to it clears it (sessions/dispatch.ts).
    retired: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    // The session that took over when this one was handed off (migration 117,
    // sessions/handOff.ts); same user, enforced by a composite foreign key.
    replacedBySessionId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    // The session a replacement dispatch took over from (migration 134, sessions/dispatch.ts); null
    // for every other session. Read by sessions/handOffConversation.ts so a chain's conversation
    // includes the replaced session's; same user, enforced by a composite foreign key.
    replacesSessionId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    // The text of the dispatch_agent call that started the session, exactly as given, or of the first
    // session of a hand-off chain (migration 128, sessions/dispatch.ts, sessions/handOff.ts); null for
    // a session the owner started and for rows from before the migration. Never sent to a client.
    originalBrief: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // When the hub first asked the agent to wrap up because its context had grown large (migration
    // 61, claude/execute.ts); null until it has. The nudge is sent at most once per session.
    contextNudgedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    ownerReply: {
      type: DataTypes.TEXT,
      allowNull: true,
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
