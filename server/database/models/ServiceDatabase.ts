import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * One database a service attachment names (migrations 76 and 89, ServiceAttachment.ts), with its
 * own user and password on the server. The first database (lowest position) uses the attachment's
 * user and secret; every other has `hub_p<projectId>_d<id>` (modules/services/names.ts
 * databaseUserOf) and a secret of its own. secretId is null only on a row whose password is not
 * sealed yet (one migration 89 filled): the next provisioning seals one.
 */
export interface ServiceDatabaseAttributes {
  id: number;
  attachmentId: number;
  instanceId: number;
  name: string;
  // 0 is the default database, the one the variables carry unless an entry names another
  position: number;
  // the attachment's (migration 89 holds them to it)
  projectId: number;
  userId: number;
  dbUser: string;
  secretId: number | null;
}

export default class ServiceDatabase
  extends Model<ServiceDatabaseAttributes, ServiceDatabaseAttributes>
  implements ServiceDatabaseAttributes
{
  declare readonly id: number;
  declare readonly attachmentId: number;
  declare readonly instanceId: number;
  declare readonly name: string;
  declare readonly position: number;
  declare readonly projectId: number;
  declare readonly userId: number;
  declare readonly dbUser: string;
  declare readonly secretId: number | null;
}

ServiceDatabase.init(
  {
    // given on insert: the database's user is named after it, before the row exists (names.ts)
    id: { type: DataTypes.BIGINT, primaryKey: true },
    attachmentId: { type: DataTypes.BIGINT, allowNull: false },
    instanceId: { type: DataTypes.BIGINT, allowNull: false },
    name: { type: DataTypes.TEXT, allowNull: false },
    position: { type: DataTypes.INTEGER, allowNull: false },
    projectId: { type: DataTypes.BIGINT, allowNull: false },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    dbUser: { type: DataTypes.TEXT, allowNull: false },
    secretId: { type: DataTypes.BIGINT, allowNull: true },
  },
  {
    modelName: 'ServiceDatabase', // Explicit modelName prevents minification issues in bundled code
    tableName: 'serviceDatabases',
    timestamps: false,
    sequelize,
  },
);
