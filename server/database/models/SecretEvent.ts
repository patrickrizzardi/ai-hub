import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { SecretEventAction, SecretKind } from '../../../shared/validation/Secret';

/*
 * One line of the secrets change log (migration 66; shared/validation/Secret.ts SecretEventView).
 * secretId and projectId have no foreign key, so a line outlives what it is about. Written only by
 * modules/secrets/events.ts.
 */
export interface SecretEventAttributes {
  id: number;
  userId: number;
  secretId: number | null;
  kind: SecretKind;
  action: SecretEventAction;
  name: string;
  previousName: string | null;
  envName: string | null;
  projectId: number | null;
  at: Date;
}

export type SecretEventCreationAttributes = Omit<
  SecretEventAttributes,
  'id' | 'at' | 'previousName' | 'envName' | 'projectId'
> &
  Partial<Pick<SecretEventAttributes, 'at' | 'previousName' | 'envName' | 'projectId'>>;

export default class SecretEvent
  extends Model<SecretEventAttributes, SecretEventCreationAttributes>
  implements SecretEventAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly secretId: number | null;
  declare readonly kind: SecretKind;
  declare readonly action: SecretEventAction;
  declare readonly name: string;
  declare readonly previousName: string | null;
  declare readonly envName: string | null;
  declare readonly projectId: number | null;
  declare readonly at: Date;
}

SecretEvent.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    secretId: { type: DataTypes.BIGINT, allowNull: true },
    kind: { type: DataTypes.TEXT, allowNull: false },
    action: { type: DataTypes.TEXT, allowNull: false },
    name: { type: DataTypes.TEXT, allowNull: false },
    previousName: { type: DataTypes.TEXT, allowNull: true },
    envName: { type: DataTypes.TEXT, allowNull: true },
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'SecretEvent', // Explicit modelName prevents minification issues in bundled code
    tableName: 'secretEvents',
    timestamps: false,
    sequelize,
  },
);
