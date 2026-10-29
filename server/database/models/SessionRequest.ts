import { DataTypes, Model } from 'sequelize';
import type { ModelAttributeColumnOptions } from 'sequelize';
import { sequelize } from '.';
import type {
  MissExpected,
  SessionRequestAttributes,
  SessionRequestCreationAttributes,
} from '../../../shared/validation/SessionRequest';

// One API request of a session's main conversation and the cache-miss detector's verdict on it
// (migration 33; shared/validation/SessionRequest.ts). Written by modules/claude/requestLog.ts.
export default class SessionRequest
  extends Model<SessionRequestAttributes, SessionRequestCreationAttributes>
  implements SessionRequestAttributes
{
  declare readonly id: number;
  declare readonly sessionId: string;
  declare readonly runId: string;
  declare readonly requestIndex: number;
  declare readonly model: string;
  declare readonly cliVersion: string | null;
  declare readonly inputTokens: number;
  declare readonly outputTokens: number;
  declare readonly cacheReadTokens: number;
  declare readonly cacheCreationTokens: number;
  declare readonly cacheCreation5mTokens: number | null;
  declare readonly cacheCreation1hTokens: number | null;
  declare readonly missTokens: number | null;
  declare readonly missExpected: MissExpected | null;
  declare readonly missAlarm: boolean;
  declare readonly createdAt: Date;
}

// Functions, not shared objects: Sequelize mutates each attribute definition it is given.
const count = (): ModelAttributeColumnOptions => ({ type: DataTypes.INTEGER, allowNull: false });
const maybeCount = (): ModelAttributeColumnOptions => ({
  type: DataTypes.INTEGER,
  allowNull: true,
});

SessionRequest.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    sessionId: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: 'sessions', key: 'id' },
      onDelete: 'CASCADE',
    },
    runId: { type: DataTypes.UUID, allowNull: false },
    requestIndex: count(),
    model: { type: DataTypes.TEXT, allowNull: false },
    cliVersion: { type: DataTypes.TEXT, allowNull: true },
    inputTokens: count(),
    outputTokens: count(),
    cacheReadTokens: count(),
    cacheCreationTokens: count(),
    cacheCreation5mTokens: maybeCount(),
    cacheCreation1hTokens: maybeCount(),
    missTokens: maybeCount(),
    missExpected: { type: DataTypes.TEXT, allowNull: true },
    missAlarm: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'SessionRequest', // Explicit modelName prevents minification issues in bundled code
    tableName: 'sessionRequests',
    timestamps: true,
    updatedAt: false,
    sequelize,
  },
);
