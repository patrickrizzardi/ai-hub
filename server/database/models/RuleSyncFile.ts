import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// What a synced path is asking the owner, when it is (migration 112).
export type RuleSyncConflictKind = 'conflict' | 'unimportable';

/*
 * One synced path of a project's rules (migration 112, modules/rulesSync/): the rule it holds, what
 * the hub and the default branch last agreed on, and the Inbox question about it while there is one.
 * Only modules/rulesSync writes it.
 */
export interface RuleSyncFileAttributes {
  id: number;
  userId: number;
  projectId: number;
  // null once the rule is deleted or left the project
  ruleId: number | null;
  path: string;
  // the canonical file text both sides last had; null before the first agreement
  syncedText: string | null;
  conflictKind: RuleSyncConflictKind | null;
  conflictTaskId: number | null;
  // the two texts the card showed (null: the side has no file or no rule)
  conflictHubText: string | null;
  conflictFileText: string | null;
  // the owner moved the card on without deciding
  conflictWithdrawn: boolean;
  createdAt: Date;
  updatedAt: Date;
}

type RuleSyncFileCreationAttributes = Pick<
  RuleSyncFileAttributes,
  'userId' | 'projectId' | 'path'
> &
  Partial<RuleSyncFileAttributes>;

export default class RuleSyncFile
  extends Model<RuleSyncFileAttributes, RuleSyncFileCreationAttributes>
  implements RuleSyncFileAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly projectId: number;
  declare readonly ruleId: number | null;
  declare readonly path: string;
  declare readonly syncedText: string | null;
  declare readonly conflictKind: RuleSyncConflictKind | null;
  declare readonly conflictTaskId: number | null;
  declare readonly conflictHubText: string | null;
  declare readonly conflictFileText: string | null;
  declare readonly conflictWithdrawn: boolean;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

RuleSyncFile.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    projectId: { type: DataTypes.BIGINT, allowNull: false },
    ruleId: { type: DataTypes.BIGINT, allowNull: true },
    path: { type: DataTypes.TEXT, allowNull: false },
    syncedText: { type: DataTypes.TEXT, allowNull: true },
    conflictKind: { type: DataTypes.TEXT, allowNull: true },
    conflictTaskId: { type: DataTypes.BIGINT, allowNull: true },
    conflictHubText: { type: DataTypes.TEXT, allowNull: true },
    conflictFileText: { type: DataTypes.TEXT, allowNull: true },
    conflictWithdrawn: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  { modelName: 'RuleSyncFile', tableName: 'ruleSyncFiles', timestamps: true, sequelize },
);
