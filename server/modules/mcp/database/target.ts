import type { McpDatabaseKind } from '../../../../shared/validation/McpServer';

export interface DatabaseTarget {
  userId: number;
  entryName: string;
  kind: McpDatabaseKind;
  host: string;
  port: number;
  name: string | null;
  username: string | null;
  password: string | null;
  tls: boolean;
  caPem: string | null;
  bastionServerId: number | null;
}

export const loginOf = (target: DatabaseTarget): string => {
  if (target.username === null) {
    throw new Error(`Database "${target.entryName}" has no username, and ${target.kind} needs one`);
  }
  return target.username;
};
