import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * A sign-in session (migration 87; modules/auth/sessions.ts): the SHA-256 of the token in the
 * browser's hub_session cookie, never the token, and when it stops being honoured.
 */
export interface AuthSessionAttributes {
  id: number;
  userId: number;
  tokenHash: Buffer;
  expiresAt: Date;
  createdAt: Date;
}

export type AuthSessionCreationAttributes = Pick<
  AuthSessionAttributes,
  'userId' | 'tokenHash' | 'expiresAt'
>;

export default class AuthSession
  extends Model<AuthSessionAttributes, AuthSessionCreationAttributes>
  implements AuthSessionAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly tokenHash: Buffer;
  declare readonly expiresAt: Date;
  declare readonly createdAt: Date;
}

AuthSession.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    tokenHash: { type: DataTypes.BLOB, allowNull: false, unique: true },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'AuthSession', // Explicit modelName prevents minification issues in bundled code
    tableName: 'authSessions',
    timestamps: true,
    updatedAt: false,
    sequelize,
  },
);
