import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  SshAccessKind,
  SshAccessLevel,
  SshAccessUntilKind,
} from '../../../shared/validation/SshAccess';

/*
 * One grant of SSH access to an agent, at a level (migrations 105, 108 and 109, modules/hostAccess/sshAccess.ts): the
 * `base` (the Tools tab's tick and timer) or the `layer` (an approved access request, over the
 * base). Live while revokedAt is null and expiresAt is null or ahead; only the hostAccess module
 * writes it, and an ended row is never changed again.
 */
export interface SshAccessAttributes {
  id: number;
  userId: number;
  agentId: number;
  kind: SshAccessKind;
  level: SshAccessLevel;
  until: SshAccessUntilKind;
  // set exactly for until hours / task / plan (sshAccess_until_check)
  hours: number | null;
  taskId: number | null;
  planId: number | null;
  expiresAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
}

export default class SshAccess
  extends Model<SshAccessAttributes, Partial<SshAccessAttributes>>
  implements SshAccessAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly agentId: number;
  declare readonly kind: SshAccessKind;
  declare readonly level: SshAccessLevel;
  declare readonly until: SshAccessUntilKind;
  declare readonly hours: number | null;
  declare readonly taskId: number | null;
  declare readonly planId: number | null;
  declare readonly expiresAt: Date | null;
  declare readonly createdAt: Date;
  declare readonly revokedAt: Date | null;
}

SshAccess.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    agentId: { type: DataTypes.BIGINT, allowNull: false },
    kind: { type: DataTypes.TEXT, allowNull: false },
    level: { type: DataTypes.TEXT, allowNull: false },
    until: { type: DataTypes.TEXT, allowNull: false },
    hours: { type: DataTypes.INTEGER, allowNull: true },
    // taskId and planId pair with userId in a composite key, so they are the user's own
    taskId: { type: DataTypes.BIGINT, allowNull: true },
    planId: { type: DataTypes.BIGINT, allowNull: true },
    expiresAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    revokedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    modelName: 'SshAccess', // Explicit modelName prevents minification issues in bundled code
    tableName: 'sshAccess',
    timestamps: false,
    sequelize,
  },
);
