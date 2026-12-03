import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * One browser sign-in ("Connect") of an MCP server that has started and not yet come back from the
 * provider (migration 148, modules/mcp/oauthFlows.ts). Only the mcp module writes this model.
 * stateHash is the SHA-256 of the `state` sent to the provider, never the state; the sealed* columns
 * hold the flow's secrets as one value sealed with the hub's key. The callback consumes the row with
 * one DELETE, so a state works once.
 */
export interface McpOAuthFlowAttributes {
  id: number;
  userId: number;
  mcpServerId: number;
  stateHash: string;
  sealedCiphertext: Buffer;
  sealedNonce: Buffer;
  sealedKeyVersion: number;
  expiresAt: Date;
  createdAt: Date;
}

export type McpOAuthFlowCreationAttributes = Omit<McpOAuthFlowAttributes, 'id' | 'createdAt'>;

export default class McpOAuthFlow
  extends Model<McpOAuthFlowAttributes, McpOAuthFlowCreationAttributes>
  implements McpOAuthFlowAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly mcpServerId: number;
  declare readonly stateHash: string;
  declare readonly sealedCiphertext: Buffer;
  declare readonly sealedNonce: Buffer;
  declare readonly sealedKeyVersion: number;
  declare readonly expiresAt: Date;
  declare readonly createdAt: Date;
}

McpOAuthFlow.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    mcpServerId: { type: DataTypes.BIGINT, allowNull: false },
    stateHash: { type: DataTypes.TEXT, allowNull: false },
    sealedCiphertext: { type: DataTypes.BLOB, allowNull: false },
    sealedNonce: { type: DataTypes.BLOB, allowNull: false },
    sealedKeyVersion: { type: DataTypes.INTEGER, allowNull: false },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'McpOAuthFlow', // Explicit modelName prevents minification issues in bundled code
    tableName: 'mcpOAuthFlows',
    timestamps: false,
    sequelize,
  },
);
