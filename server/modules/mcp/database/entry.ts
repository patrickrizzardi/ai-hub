import type McpServer from '../../../database/models/McpServer';
import { mcpDatabaseUrl } from '../../../../shared/validation/McpServer';
import type {
  McpDatabaseCreate,
  McpDatabaseKind,
  McpDatabaseView,
} from '../../../../shared/validation/McpServer';
import { readMcpKey } from '../../secrets';
import type { DatabaseTarget } from './target';

export interface DatabaseRef {
  kind: McpDatabaseKind;
  host: string;
  port: number;
  name: string | null;
  username: string;
  tls: boolean;
  caPem: string | null;
  bastionServerId: number | null;
  passwordSecretId: number | null;
}

export type DatabaseColumns = Pick<
  McpServer,
  | 'url'
  | 'databaseKind'
  | 'databaseHost'
  | 'databasePort'
  | 'databaseName'
  | 'databaseUsername'
  | 'databaseTls'
  | 'databaseCaPem'
  | 'bastionServerId'
>;

export const databaseColumns = (
  database: Omit<McpDatabaseCreate, 'password'>,
): DatabaseColumns => ({
  url: mcpDatabaseUrl(database),
  databaseKind: database.kind,
  databaseHost: database.host,
  databasePort: database.port,
  databaseName: database.name,
  databaseUsername: database.username,
  databaseTls: database.tls,
  databaseCaPem: database.caPem,
  bastionServerId: database.bastionServerId,
});

export const databaseRefOf = (
  server: Pick<
    McpServer,
    | 'databaseKind'
    | 'databaseHost'
    | 'databasePort'
    | 'databaseName'
    | 'databaseUsername'
    | 'databaseTls'
    | 'databaseCaPem'
    | 'bastionServerId'
    | 'secretId'
  >,
): DatabaseRef | null => {
  const { databaseKind, databaseHost, databasePort, databaseUsername, databaseTls } = server;
  if (
    databaseKind === null ||
    databaseHost === null ||
    databasePort === null ||
    databaseUsername === null ||
    databaseTls === null
  ) {
    return null;
  }
  return {
    kind: databaseKind,
    host: databaseHost,
    port: databasePort,
    name: server.databaseName,
    username: databaseUsername,
    tls: databaseTls,
    caPem: server.databaseCaPem,
    bastionServerId: server.bastionServerId,
    passwordSecretId: server.secretId,
  };
};

export const databaseViewOf = (
  server: Parameters<typeof databaseRefOf>[0],
): McpDatabaseView | null => {
  const ref = databaseRefOf(server);
  if (ref === null) return null;
  return {
    kind: ref.kind,
    host: ref.host,
    port: ref.port,
    name: ref.name,
    username: ref.username,
    tls: ref.tls,
    caPem: ref.caPem,
    bastionServerId: ref.bastionServerId,
    hasPassword: ref.passwordSecretId !== null,
  };
};

export type TargetResult = { ok: true; target: DatabaseTarget } | { ok: false; error: string };

export const targetOf = async (
  entry: { userId: number; name: string },
  ref: DatabaseRef,
): Promise<TargetResult> => {
  let password: string | null = null;
  if (ref.passwordSecretId !== null) {
    try {
      password = await readMcpKey(entry.userId, ref.passwordSecretId);
    } catch (error) {
      console.error(`Opening the password of database entry ${entry.name} failed`, error);
      return {
        ok: false,
        error: `Database "${entry.name}": its password could not be read with the hub's key. The owner enters it again on the MCP page.`,
      };
    }
  }
  return {
    ok: true,
    target: {
      userId: entry.userId,
      entryName: entry.name,
      kind: ref.kind,
      host: ref.host,
      port: ref.port,
      name: ref.name,
      username: ref.username,
      password,
      tls: ref.tls,
      caPem: ref.caPem,
      bastionServerId: ref.bastionServerId,
    },
  };
};
