import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  AttachmentFailureKind,
  AttachmentScope,
} from '../../../shared/validation/ServiceAttachment';

/*
 * A project's attachment to one service version, its databases and its environment variables
 * (migration 76, modules/services/attachments.ts). Only the services module writes these. dbUser is
 * `hub_p<projectId>` (the database checks it); secretId is the sealed password, kind `service`,
 * which never leaves the server. Both are the first database's credentials, or the only ones of a
 * service with no databases; every other database has its own (ServiceDatabase.ts).
 */
export interface ServiceAttachmentAttributes {
  id: number;
  userId: number;
  projectId: number;
  instanceId: number;
  // the instance's project, which the database holds equal to projectId (migration 96): the key
  // that ties the attachment to an instance of its own project
  instanceProjectId: number;
  service: string;
  version: string;
  scope: AttachmentScope;
  dbUser: string;
  secretId: number;
  lastUsedAt: Date | null;
  // why its last provisioning failed, scrubbed; null once one succeeds
  failure: string | null;
  // which kind of failure, set with it (migration 76)
  failureKind: AttachmentFailureKind | null;
  provisioned: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type ServiceAttachmentCreationAttributes = Omit<
  ServiceAttachmentAttributes,
  'lastUsedAt' | 'failure' | 'failureKind' | 'provisioned' | 'createdAt' | 'updatedAt'
>;

export default class ServiceAttachment
  extends Model<ServiceAttachmentAttributes, ServiceAttachmentCreationAttributes>
  implements ServiceAttachmentAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly projectId: number;
  declare readonly instanceId: number;
  declare readonly instanceProjectId: number;
  declare readonly service: string;
  declare readonly version: string;
  declare readonly scope: AttachmentScope;
  declare readonly dbUser: string;
  declare readonly secretId: number;
  declare readonly lastUsedAt: Date | null;
  declare readonly failure: string | null;
  declare readonly failureKind: AttachmentFailureKind | null;
  declare readonly provisioned: boolean;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

ServiceAttachment.init(
  {
    // given on insert: the attachment's password secret is named after it (attachments.ts)
    id: { type: DataTypes.BIGINT, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    projectId: { type: DataTypes.BIGINT, allowNull: false },
    instanceId: { type: DataTypes.BIGINT, allowNull: false },
    instanceProjectId: { type: DataTypes.BIGINT, allowNull: false },
    service: { type: DataTypes.TEXT, allowNull: false },
    version: { type: DataTypes.TEXT, allowNull: false },
    scope: { type: DataTypes.TEXT, allowNull: false },
    dbUser: { type: DataTypes.TEXT, allowNull: false },
    secretId: { type: DataTypes.BIGINT, allowNull: false },
    lastUsedAt: { type: DataTypes.DATE, allowNull: true },
    failure: { type: DataTypes.TEXT, allowNull: true },
    failureKind: { type: DataTypes.TEXT, allowNull: true },
    provisioned: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'ServiceAttachment', // Explicit modelName prevents minification issues in bundled code
    tableName: 'serviceAttachments',
    timestamps: true,
    sequelize,
  },
);
