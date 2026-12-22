import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  HubChoiceName,
  HubListName,
  HubSettingName,
  HubToggleName,
} from '../../../shared/validation/HubSettings';

// The hub's one settings row (migration 24; cacheMissTokens from migration 33, taskDependencyGate from 51,
// worktreeIdleDays from 71, noteBudgetTokens from 97, maxTurns and
// refuseContextLimitWorkers from 120, autoNameSessions from 133, the nudge list from 185): a nullable column
// per setting, null when not stored.
export type HubSettingsAttributes = Record<HubSettingName, number | null> &
  Record<HubChoiceName, string | null> &
  Record<HubListName, Array<number> | null> &
  Record<HubToggleName, boolean | null> & {
    id: number;
    updatedAt: Date;
  };

export default class HubSettings
  extends Model<HubSettingsAttributes, Partial<HubSettingsAttributes>>
  implements HubSettingsAttributes
{
  declare readonly id: number;
  declare readonly maxRunningSessions: number | null;
  declare readonly waitTimeoutSeconds: number | null;
  declare readonly runNudgeSeconds: number | null;
  declare readonly contextNudgeLevels: Array<number> | null;
  declare readonly contextNudgeEveryTokens: number | null;
  declare readonly stallSeconds: number | null;
  declare readonly cacheMissTokens: number | null;
  declare readonly worktreeIdleDays: number | null;
  declare readonly noteBudgetTokens: number | null;
  declare readonly maxTurns: number | null;
  declare readonly taskDependencyGate: string | null;
  declare readonly refuseContextLimitWorkers: boolean | null;
  declare readonly autoNameSessions: boolean | null;
  declare readonly updatedAt: Date;
}

const setting = { type: DataTypes.INTEGER, allowNull: true };

HubSettings.init(
  {
    id: { type: DataTypes.SMALLINT, primaryKey: true },
    maxRunningSessions: { ...setting },
    waitTimeoutSeconds: { ...setting },
    runNudgeSeconds: { ...setting },
    contextNudgeLevels: { type: DataTypes.ARRAY(DataTypes.INTEGER), allowNull: true },
    contextNudgeEveryTokens: { ...setting },
    stallSeconds: { ...setting },
    cacheMissTokens: { ...setting },
    worktreeIdleDays: { ...setting },
    noteBudgetTokens: { ...setting },
    maxTurns: { ...setting },
    taskDependencyGate: { type: DataTypes.TEXT, allowNull: true },
    refuseContextLimitWorkers: { type: DataTypes.BOOLEAN, allowNull: true },
    autoNameSessions: { type: DataTypes.BOOLEAN, allowNull: true },
    updatedAt: { type: DataTypes.DATE, allowNull: false },
  },
  {
    modelName: 'HubSettings', // Explicit modelName prevents minification issues in bundled code
    tableName: 'hubSettings',
    timestamps: true,
    createdAt: false,
    sequelize,
  },
);
