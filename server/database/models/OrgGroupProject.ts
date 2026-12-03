import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { OrgGroupProjectAttributes } from '../../../shared/validation/Org';

// A project linked to an org group (migration 149; shared/validation/Org.ts): every agent whose seat
// is in the group may use it (server/modules/projects/agentAccess.ts).
export default class OrgGroupProject
  extends Model<
    OrgGroupProjectAttributes,
    Omit<OrgGroupProjectAttributes, 'createdAt'> & { createdAt?: Date }
  >
  implements OrgGroupProjectAttributes
{
  declare readonly groupId: number;
  declare readonly projectId: number;
  declare readonly userId: number;
  declare readonly createdAt: Date;
}

OrgGroupProject.init(
  {
    groupId: { type: DataTypes.BIGINT, primaryKey: true },
    projectId: { type: DataTypes.BIGINT, primaryKey: true },
    // The composite foreign keys (groupId, userId) and (projectId, userId) in the migration make the
    // database reject a link between one user's group and another user's project.
    userId: { type: DataTypes.BIGINT, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'OrgGroupProject', // Explicit modelName prevents minification issues in bundled code
    tableName: 'orgGroupProjects',
    timestamps: false,
    sequelize,
  },
);
