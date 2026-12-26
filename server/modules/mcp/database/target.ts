import type { McpDatabaseKind } from '../../../../shared/validation/McpServer';

export interface DatabaseTarget {
  userId: number;
  entryName: string;
  kind: McpDatabaseKind;
  host: string;
  port: number;
  name: string | null;
  username: string;
  password: string | null;
  tls: boolean;
  caPem: string | null;
  bastionServerId: number | null;
}
