import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { ServiceState } from '../../../shared/validation/Services';

/*
 * One service container the hub runs (migration 75), one per project, service and version. Only
 * modules/services writes it. What a client sees is shared/validation/Services.ts
 * ServiceInstanceView; containerKey is the hub's own: it names the container and the volume in the
 * services daemon (modules/services/instances.ts). projectId is null only on a shared instance
 * migration 96 retired, which reconcile removes at the hub's start (modules/services/reconcile.ts).
 */
export interface ServiceInstanceAttributes {
  id: number;
  service: string;
  version: string;
  projectId: number | null;
  containerKey: string;
  port: number;
  state: ServiceState;
  failure: string | null;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date | null;
  // when the owner last wiped its data; null again once it has started over a fresh volume
  wipedAt: Date | null;
  wipePending: boolean;
}

export type ServiceInstanceCreationAttributes = Pick<
  ServiceInstanceAttributes,
  'service' | 'version' | 'projectId' | 'port'
>;

export default class ServiceInstance
  extends Model<ServiceInstanceAttributes, ServiceInstanceCreationAttributes>
  implements ServiceInstanceAttributes
{
  declare readonly id: number;
  declare readonly service: string;
  declare readonly version: string;
  declare readonly projectId: number | null;
  declare readonly containerKey: string;
  declare readonly port: number;
  declare readonly state: ServiceState;
  declare readonly failure: string | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
  declare readonly startedAt: Date | null;
  declare readonly wipedAt: Date | null;
  declare readonly wipePending: boolean;
}

ServiceInstance.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    service: { type: DataTypes.TEXT, allowNull: false },
    version: { type: DataTypes.TEXT, allowNull: false },
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    containerKey: { type: DataTypes.UUID, allowNull: false, defaultValue: DataTypes.UUIDV4 },
    port: { type: DataTypes.INTEGER, allowNull: false },
    state: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'stopped' },
    failure: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    startedAt: { type: DataTypes.DATE, allowNull: true },
    wipedAt: { type: DataTypes.DATE, allowNull: true },
    wipePending: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    modelName: 'ServiceInstance', // Explicit modelName prevents minification issues in bundled code
    tableName: 'serviceInstances',
    timestamps: true,
    sequelize,
  },
);
