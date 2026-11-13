import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * One SSH server a user added (migration 104, modules/hostAccess/servers.ts). Only the hostAccess
 * module writes this model. keySecretId is the sealed private key, a secret of kind `server`; the
 * key never leaves the server side, and keyFingerprint (its public SHA256 fingerprint) is all any
 * answer shows of it. hostKey and hostKeyConfirmedAt are filled by the host-key confirm;
 * hostKeyChangedAt is set, with hostKeyConfirmedAt cleared and the old pin kept, when a connection
 * finds a different key (migration 105). loginUid and loginUidCheckedAt are for a connection test.
 */
export interface ServerAttributes {
  id: number;
  userId: number;
  name: string;
  host: string;
  port: number;
  sshUser: string;
  keySecretId: number | null;
  keyFingerprint: string | null;
  hostKey: string | null;
  hostKeyConfirmedAt: Date | null;
  hostKeyChangedAt: Date | null;
  riskAcknowledgedAt: Date | null;
  loginUid: number | null;
  loginUidCheckedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ServerCreationAttributes = Pick<
  ServerAttributes,
  'userId' | 'name' | 'host' | 'port' | 'sshUser'
> &
  Partial<Pick<ServerAttributes, 'riskAcknowledgedAt'>>;

export default class Server
  extends Model<ServerAttributes, ServerCreationAttributes>
  implements ServerAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly name: string;
  declare readonly host: string;
  declare readonly port: number;
  declare readonly sshUser: string;
  declare readonly keySecretId: number | null;
  declare readonly keyFingerprint: string | null;
  declare readonly hostKey: string | null;
  declare readonly hostKeyConfirmedAt: Date | null;
  declare readonly hostKeyChangedAt: Date | null;
  declare readonly riskAcknowledgedAt: Date | null;
  declare readonly loginUid: number | null;
  declare readonly loginUidCheckedAt: Date | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Server.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    name: { type: DataTypes.TEXT, allowNull: false },
    host: { type: DataTypes.TEXT, allowNull: false },
    port: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 22 },
    sshUser: { type: DataTypes.TEXT, allowNull: false },
    keySecretId: { type: DataTypes.BIGINT, allowNull: true },
    keyFingerprint: { type: DataTypes.TEXT, allowNull: true },
    hostKey: { type: DataTypes.TEXT, allowNull: true },
    hostKeyConfirmedAt: { type: DataTypes.DATE, allowNull: true },
    hostKeyChangedAt: { type: DataTypes.DATE, allowNull: true },
    riskAcknowledgedAt: { type: DataTypes.DATE, allowNull: true },
    loginUid: { type: DataTypes.BIGINT, allowNull: true },
    loginUidCheckedAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'Server', // Explicit modelName prevents minification issues in bundled code
    tableName: 'servers',
    timestamps: true,
    sequelize,
  },
);
