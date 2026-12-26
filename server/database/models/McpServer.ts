import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  McpConnectResult,
  McpDatabaseKind,
  McpOAuthSettings,
  McpTestResult,
} from '../../../shared/validation/McpServer';

/*
 * One remote MCP server a user added (migration 129, modules/mcp/servers.ts). Only the mcp module
 * writes this model. secretId is the sealed API key, a secret of kind `mcp`, null for a server that
 * needs none; the key never leaves the server side, and `hasKey` is all any answer shows of it.
 * testedAt and testResult are the last Test, set together. oauthClientId and oauthSecretId (migration
 * 146) are the OAuth sign-in instead of a key: the client ID, and the sealed secret holding the client
 * secret, refresh token and cached access token (modules/mcp/bearerToken.ts); never both with secretId.
 * oauthSettings (migration 148) is what the owner typed for the Connect (scope, extra parameters,
 * entered addresses): not secret. oauthConnectResult is how the last Connect that came back ended.
 */
export interface McpServerAttributes {
  id: number;
  userId: number;
  name: string;
  url: string;
  secretId: number | null;
  oauthClientId: string | null;
  oauthSecretId: number | null;
  oauthSettings: McpOAuthSettings | null;
  oauthConnectResult: McpConnectResult | null;
  // where it runs on one of the owner's SSH servers (migration 150, mcp/tunnel.ts), all null or all set
  sshServerId: number | null;
  sshPort: number | null;
  sshPath: string | null;
  databaseKind: McpDatabaseKind | null;
  databaseHost: string | null;
  databasePort: number | null;
  databaseUsername: string | null;
  databaseTls: boolean | null;
  databaseName: string | null;
  databaseCaPem: string | null;
  bastionServerId: number | null;
  testedAt: Date | null;
  testResult: McpTestResult | null;
  createdAt: Date;
  updatedAt: Date;
}

export type McpServerCreationAttributes = Pick<McpServerAttributes, 'userId' | 'name' | 'url'> &
  Partial<
    Pick<
      McpServerAttributes,
      | 'sshServerId'
      | 'sshPort'
      | 'sshPath'
      | 'databaseKind'
      | 'databaseHost'
      | 'databasePort'
      | 'databaseUsername'
      | 'databaseTls'
      | 'databaseName'
      | 'databaseCaPem'
      | 'bastionServerId'
    >
  >;

export default class McpServer
  extends Model<McpServerAttributes, McpServerCreationAttributes>
  implements McpServerAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly name: string;
  declare readonly url: string;
  declare readonly secretId: number | null;
  declare readonly oauthClientId: string | null;
  declare readonly oauthSecretId: number | null;
  declare readonly oauthSettings: McpOAuthSettings | null;
  declare readonly oauthConnectResult: McpConnectResult | null;
  declare readonly sshServerId: number | null;
  declare readonly sshPort: number | null;
  declare readonly sshPath: string | null;
  declare readonly databaseKind: McpDatabaseKind | null;
  declare readonly databaseHost: string | null;
  declare readonly databasePort: number | null;
  declare readonly databaseUsername: string | null;
  declare readonly databaseTls: boolean | null;
  declare readonly databaseName: string | null;
  declare readonly databaseCaPem: string | null;
  declare readonly bastionServerId: number | null;
  declare readonly testedAt: Date | null;
  declare readonly testResult: McpTestResult | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

McpServer.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    name: { type: DataTypes.TEXT, allowNull: false },
    url: { type: DataTypes.TEXT, allowNull: false },
    secretId: { type: DataTypes.BIGINT, allowNull: true },
    oauthClientId: { type: DataTypes.TEXT, allowNull: true },
    oauthSecretId: { type: DataTypes.BIGINT, allowNull: true },
    oauthSettings: { type: DataTypes.JSONB, allowNull: true },
    oauthConnectResult: { type: DataTypes.JSONB, allowNull: true },
    sshServerId: { type: DataTypes.BIGINT, allowNull: true },
    sshPort: { type: DataTypes.INTEGER, allowNull: true },
    sshPath: { type: DataTypes.TEXT, allowNull: true },
    databaseKind: { type: DataTypes.TEXT, allowNull: true },
    databaseHost: { type: DataTypes.TEXT, allowNull: true },
    databasePort: { type: DataTypes.INTEGER, allowNull: true },
    databaseUsername: { type: DataTypes.TEXT, allowNull: true },
    databaseTls: { type: DataTypes.BOOLEAN, allowNull: true },
    databaseName: { type: DataTypes.TEXT, allowNull: true },
    databaseCaPem: { type: DataTypes.TEXT, allowNull: true },
    bastionServerId: { type: DataTypes.BIGINT, allowNull: true },
    testedAt: { type: DataTypes.DATE, allowNull: true },
    testResult: { type: DataTypes.JSONB, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'McpServer', // Explicit modelName prevents minification issues in bundled code
    tableName: 'mcpServers',
    timestamps: true,
    sequelize,
  },
);
