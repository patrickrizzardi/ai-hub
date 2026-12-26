import type {
  McpDatabaseKind,
  McpServerCreate,
  McpServerPatch,
  McpServerView,
} from '@shared/validation/McpServer';
import { MCP_SERVER_NAME_PATTERN } from '@shared/validation/McpServer';

import type { KeyChoice } from './mcpDraft';

export type DatabaseRoute = 'direct' | 'bastion';

export const databaseKindWords: Record<McpDatabaseKind, string> = {
  postgres: 'Postgres',
  mysql: 'MySQL',
  redis: 'Redis',
};

export const defaultPortOf: Record<McpDatabaseKind, string> = {
  postgres: '5432',
  mysql: '3306',
  redis: '6379',
};

export interface DatabaseDraft {
  readonly name: string;
  readonly kind: McpDatabaseKind;
  readonly route: DatabaseRoute;
  readonly bastionServerId: string;
  readonly host: string;
  readonly port: string;
  readonly portTyped: boolean;
  readonly databaseName: string;
  readonly username: string;
  readonly password: string;
  readonly passwordChoice: KeyChoice;
  readonly tls: boolean;
  readonly caPem: string;
}

export const blankDatabaseDraft = (name = ''): DatabaseDraft => ({
  name,
  kind: 'postgres',
  route: 'direct',
  bastionServerId: '',
  host: '',
  port: defaultPortOf.postgres,
  portTyped: false,
  databaseName: '',
  username: '',
  password: '',
  passwordChoice: 'keep',
  tls: false,
  caPem: '',
});

export const databaseDraftOf = (server: McpServerView): DatabaseDraft => {
  const { database } = server;
  if (database === null) {
    return blankDatabaseDraft(server.name);
  }
  return {
    name: server.name,
    kind: database.kind,
    route: database.bastionServerId === null ? 'direct' : 'bastion',
    bastionServerId: database.bastionServerId === null ? '' : String(database.bastionServerId),
    host: database.host,
    port: String(database.port),
    portTyped: true,
    databaseName: database.name ?? '',
    username: database.username ?? '',
    password: '',
    passwordChoice: 'keep',
    tls: database.tls,
    caPem: database.caPem ?? '',
  };
};

export const withKind = (draft: DatabaseDraft, kind: McpDatabaseKind): DatabaseDraft => ({
  ...draft,
  kind,
  port: draft.portTyped ? draft.port : defaultPortOf[kind],
});

export type DatabaseField =
  'name' | 'bastion' | 'host' | 'port' | 'databaseName' | 'username' | 'caPem';

export type DatabaseProblems = Partial<Record<DatabaseField, string>>;

export const databaseFieldOrder: ReadonlyArray<DatabaseField> = [
  'name',
  'bastion',
  'host',
  'port',
  'databaseName',
  'username',
  'caPem',
];

const REDIS_DATABASE_NUMBER = /^([0-9]|1[0-5])$/;
const PEM_START = '-----BEGIN CERTIFICATE-----';

export const databaseProblems = (
  draft: DatabaseDraft,
  otherNames: ReadonlyArray<string>,
): DatabaseProblems => {
  const problems: Record<string, string> = {};
  if (draft.name === '') {
    problems['name'] = 'Give it a name.';
  } else if (!MCP_SERVER_NAME_PATTERN.test(draft.name)) {
    problems['name'] = 'Use lowercase letters, digits and “_”, starting with a letter.';
  } else if (otherNames.includes(draft.name)) {
    problems['name'] = 'Another server already has this name.';
  }
  if (draft.route === 'bastion' && draft.bastionServerId === '') {
    problems['bastion'] = 'Pick the SSH server to go through, or choose Directly.';
  }
  if (draft.host.trim() === '') {
    problems['host'] = 'The database’s host name or IP.';
  }
  const port = Number(draft.port);
  if (draft.port.trim() === '' || !Number.isInteger(port) || port < 1 || port > 65_535) {
    problems['port'] = 'A port from 1 to 65535.';
  }
  const databaseName = draft.databaseName.trim();
  if (draft.kind === 'redis' && databaseName !== '' && !REDIS_DATABASE_NUMBER.test(databaseName)) {
    problems['databaseName'] = 'A DB number from 0 to 15, or empty.';
  }
  if (draft.kind !== 'redis' && draft.username.trim() === '') {
    problems['username'] = 'The user the hub signs in as.';
  }
  const caPem = draft.caPem.trim();
  if (draft.tls && caPem !== '' && !caPem.startsWith(PEM_START)) {
    problems['caPem'] = `A PEM certificate starts with ${PEM_START}.`;
  }
  return problems;
};

const textOrNull = (text: string): string | null => (text.trim() === '' ? null : text.trim());

const configurationOf = (
  draft: DatabaseDraft,
): Omit<NonNullable<McpServerCreate['database']>, 'password'> => ({
  kind: draft.kind,
  host: draft.host.trim(),
  port: Number(draft.port),
  name: textOrNull(draft.databaseName),
  username: textOrNull(draft.username),
  tls: draft.tls,
  caPem: draft.tls ? textOrNull(draft.caPem) : null,
  bastionServerId: draft.route === 'bastion' ? Number(draft.bastionServerId) : null,
});

export const createDatabaseBodyOf = (draft: DatabaseDraft): McpServerCreate => ({
  name: draft.name,
  database: {
    ...configurationOf(draft),
    ...(draft.password === '' ? {} : { password: draft.password }),
  },
});

const passwordChangeOf = (
  draft: DatabaseDraft,
  stored: NonNullable<McpServerView['database']> | null,
): { password?: string | null } => {
  if (draft.passwordChoice === 'remove') {
    return { password: null };
  }
  const typedIsNew = stored?.hasPassword !== true || draft.passwordChoice === 'replace';
  return typedIsNew && draft.password !== '' ? { password: draft.password } : {};
};

const sameConfiguration = (
  stored: NonNullable<McpServerView['database']>,
  configuration: ReturnType<typeof configurationOf>,
): boolean =>
  stored.kind === configuration.kind &&
  stored.host === configuration.host &&
  stored.port === configuration.port &&
  stored.name === configuration.name &&
  stored.username === configuration.username &&
  stored.tls === configuration.tls &&
  stored.caPem === configuration.caPem &&
  stored.bastionServerId === configuration.bastionServerId;

export const patchDatabaseBodyOf = (
  stored: McpServerView,
  draft: DatabaseDraft,
): McpServerPatch | null => {
  const configuration = configurationOf(draft);
  const passwordChange = passwordChangeOf(draft, stored.database);
  const passwordChanges = Object.keys(passwordChange).length > 0;
  const configurationChanges =
    stored.database === null || !sameConfiguration(stored.database, configuration);
  const nameChange = draft.name === stored.name ? {} : { name: draft.name };
  const databaseChange =
    configurationChanges || passwordChanges
      ? { database: { ...configuration, ...passwordChange } }
      : {};
  const patch = { ...nameChange, ...databaseChange };
  return Object.keys(patch).length === 0 ? null : patch;
};

export const databasePlaceWords = (database: NonNullable<McpServerView['database']>): string => {
  const base = `${database.host}:${database.port}`;
  if (database.name === null) {
    return base;
  }
  return database.kind === 'redis' ? `${base} · db ${database.name}` : `${base}/${database.name}`;
};

const fieldOfChange: Readonly<Record<keyof DatabaseDraft, DatabaseField | null>> = {
  name: 'name',
  kind: null,
  route: 'bastion',
  bastionServerId: 'bastion',
  host: 'host',
  port: 'port',
  portTyped: null,
  databaseName: 'databaseName',
  username: 'username',
  password: null,
  passwordChoice: null,
  tls: 'caPem',
  caPem: 'caPem',
};

export const withoutProblemsOf = (
  problems: DatabaseProblems,
  change: Partial<DatabaseDraft>,
): DatabaseProblems => {
  const cleared = new Set(
    Object.keys(change).map((key) => fieldOfChange[key as keyof DatabaseDraft]),
  );
  return Object.fromEntries(
    Object.entries(problems).filter(([field]) => !cleared.has(field as DatabaseField)),
  );
};

export const deleteWarningOf = (name: string, agentCount: number, hasPassword: boolean): string => {
  const agents =
    agentCount === 0
      ? 'No agent uses it.'
      : `${agentCount} ${agentCount === 1 ? 'agent loses' : 'agents lose'} its tool at once.`;
  return `Delete ${name}? ${agents}${hasPassword ? ' Its sealed password goes too.' : ''} This can’t be undone.`;
};
