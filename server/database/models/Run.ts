import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  RunAttributes,
  RunCreationAttributes,
  RunErrorKind,
  RunOutcome,
} from '../../../shared/validation/Run';

// One run of a session, open while it runs and closed once when it ends (migration 34;
// shared/validation/Run.ts). Written by modules/sessions/runLog.ts.
export default class Run
  extends Model<RunAttributes, RunCreationAttributes>
  implements RunAttributes
{
  declare readonly id: number;
  declare readonly runId: string;
  declare readonly sessionId: string;
  declare readonly userId: number;
  declare readonly startedAt: Date;
  declare readonly endedAt: Date | null;
  declare readonly outcome: RunOutcome | null;
  declare readonly error: string | null;
  declare readonly errorKind: RunErrorKind | null;
  declare readonly reply: string | null;
  declare readonly replyTruncated: boolean;
}

Run.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    runId: { type: DataTypes.UUID, allowNull: false, unique: true },
    // with userId, a composite foreign key to sessions (id, userId), so the session is the user's
    sessionId: { type: DataTypes.UUID, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    startedAt: { type: DataTypes.DATE, allowNull: false },
    endedAt: { type: DataTypes.DATE, allowNull: true },
    outcome: { type: DataTypes.TEXT, allowNull: true },
    error: { type: DataTypes.TEXT, allowNull: true },
    errorKind: { type: DataTypes.TEXT, allowNull: true },
    reply: { type: DataTypes.TEXT, allowNull: true },
    replyTruncated: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    modelName: 'Run', // Explicit modelName prevents minification issues in bundled code
    tableName: 'runs',
    timestamps: false,
    sequelize,
  },
);
