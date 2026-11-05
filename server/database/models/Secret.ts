import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { SecretKind, SecretTestResult } from '../../../shared/validation/Secret';

/*
 * One sealed key or token (migration 69). Only modules/secrets writes this model or opens a value;
 * elsewhere it is only counted (projects/projects.ts asks whether a user has a GitHub token before
 * a clone). The attributes stay out of shared/ on purpose, since ciphertext and nonce must never be
 * part of a type a response is built from. What a client sees is shared/validation/Secret.ts SecretView.
 */
export interface SecretAttributes {
  id: number;
  userId: number;
  kind: SecretKind;
  name: string;
  // the AES-256-GCM ciphertext with its 16-byte tag at the end (modules/secrets/crypto.ts)
  ciphertext: Buffer;
  nonce: Buffer;
  keyVersion: number;
  multiline: boolean;
  // a project variable that is plain configuration (migration 78): not scrubbed from agent output,
  // and its value shown in its view; false (a secret) for every other row
  plain: boolean;
  projectId: number | null;
  envName: string | null;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  testedAt: Date | null;
  testResult: SecretTestResult | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SecretCreationAttributes = Omit<
  SecretAttributes,
  'plain' | 'expiresAt' | 'lastUsedAt' | 'testedAt' | 'testResult' | 'createdAt' | 'updatedAt'
> &
  Partial<
    Pick<
      SecretAttributes,
      'plain' | 'expiresAt' | 'lastUsedAt' | 'testedAt' | 'testResult' | 'createdAt'
    >
  >;

export default class Secret
  extends Model<SecretAttributes, SecretCreationAttributes>
  implements SecretAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly kind: SecretKind;
  declare readonly name: string;
  declare readonly ciphertext: Buffer;
  declare readonly nonce: Buffer;
  declare readonly keyVersion: number;
  declare readonly multiline: boolean;
  declare readonly plain: boolean;
  declare readonly projectId: number | null;
  declare readonly envName: string | null;
  declare readonly expiresAt: Date | null;
  declare readonly lastUsedAt: Date | null;
  declare readonly testedAt: Date | null;
  declare readonly testResult: SecretTestResult | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Secret.init(
  {
    // given on insert: the id is part of what the ciphertext is bound to, so the store takes it
    // from the sequence before it seals (modules/secrets/store.ts)
    id: { type: DataTypes.BIGINT, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    kind: { type: DataTypes.TEXT, allowNull: false },
    name: { type: DataTypes.TEXT, allowNull: false },
    ciphertext: { type: DataTypes.BLOB, allowNull: false },
    nonce: { type: DataTypes.BLOB, allowNull: false },
    keyVersion: { type: DataTypes.INTEGER, allowNull: false },
    multiline: { type: DataTypes.BOOLEAN, allowNull: false },
    plain: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // with userId, a composite foreign key to projects (id, userId), so the project is the user's
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    envName: { type: DataTypes.TEXT, allowNull: true },
    expiresAt: { type: DataTypes.DATE, allowNull: true },
    lastUsedAt: { type: DataTypes.DATE, allowNull: true },
    testedAt: { type: DataTypes.DATE, allowNull: true },
    testResult: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'Secret', // Explicit modelName prevents minification issues in bundled code
    tableName: 'secrets',
    timestamps: true,
    sequelize,
  },
);
