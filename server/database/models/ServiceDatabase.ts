import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

// One database a service attachment names (migration 75, ServiceAttachment.ts).
export interface ServiceDatabaseAttributes {
  id: number;
  attachmentId: number;
  instanceId: number;
  name: string;
  // 0 is the default database, the one the variables carry unless an entry names another
  position: number;
}

export default class ServiceDatabase
  extends Model<ServiceDatabaseAttributes, Omit<ServiceDatabaseAttributes, 'id'>>
  implements ServiceDatabaseAttributes
{
  declare readonly id: number;
  declare readonly attachmentId: number;
  declare readonly instanceId: number;
  declare readonly name: string;
  declare readonly position: number;
}

ServiceDatabase.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    attachmentId: { type: DataTypes.BIGINT, allowNull: false },
    instanceId: { type: DataTypes.BIGINT, allowNull: false },
    name: { type: DataTypes.TEXT, allowNull: false },
    position: { type: DataTypes.INTEGER, allowNull: false },
  },
  {
    modelName: 'ServiceDatabase', // Explicit modelName prevents minification issues in bundled code
    tableName: 'serviceDatabases',
    timestamps: false,
    sequelize,
  },
);
