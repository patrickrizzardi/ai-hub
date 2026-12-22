import type { HealthcheckConfig } from './daemon';
import type { ImageRegistry } from './imageTags';
import type { EnvValueKind } from '../../../shared/validation/ServiceAttachment';

/*
 * What a service is to the hub (docs/services.md, "The catalog and the settings"): one definition
 * per service, in definitions/, listed once in registry.ts. Everything that differs between
 * Postgres, MySQL and Dragonfly lives here, so the instance lifecycle (instances.ts) never names a
 * service. A fourth service is one file implementing this interface and one line in the registry.
 * Every service runs one container per project, service and version, so nothing a project's users
 * (or its admin variables) do on an instance reaches another project.
 *
 * The instance's admin password is generated when its container is created and lives only in that
 * container's environment, which only the hub can read (the daemon's socket is the hub's alone);
 * a wipe makes a new container and a new password with the new volume. A launch reads it from
 * there for the project's admin variables (runtimeEnv.ts). A project's users and
 * passwords (one per database) are not the instance's: the caller (the attachments,
 * docs/services.md) passes each to provision on every start, so a wiped volume comes back with the
 * project's users and empty databases.
 */

/*
 * STARTING_CAP_MS and STARTING_CEILING_MS (shared, so the Services page counts against the same
 * numbers): the longest the hub waits for a container whose health check is still `starting` while
 * its log shows nothing new (the cap), and the longest in all (the ceiling): a database replaying
 * its log after a crash is legitimately starting for minutes, and as long as its log keeps moving
 * the wait goes on (start.ts). Every definition's health check gives the daemon the ceiling as its
 * start period, so the daemon reports `starting`, not `unhealthy`, for as long as the hub keeps
 * waiting; the daemon flips a check to `unhealthy` three failed probes after the start period,
 * which would make the hub kill a database mid-recovery.
 */
export { STARTING_CAP_MS, STARTING_CEILING_MS } from '../../../shared/validation/Services';

// Where the hub reaches a running instance, and as whom.
export interface AdminTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  version: string;
  // how long opening the connection waits for a server that is not accepting them yet
  // (ADMIN_CONNECT_WAIT_MS when unset); only a test sets it
  connectWaitMs?: number;
}

/*
 * One user on an instance and the databases it owns: an attachment's first database with the
 * attachment's own user, each other database with a user of its own (names.ts), or a Dragonfly
 * attachment's one user with none. Names are checked by the definition (namePattern) before any
 * statement uses them.
 *  - user: unique to it on the instance and never made from a database name (the attachments
 *    derive it from the project id and the database row's id), since provision brings an existing
 *    user's password up to date: two databases that reached one name would share a user.
 *
 * Provision converges on that state from any state, on every call: the user exists with this
 * password and its rights, each database exists and is this user's alone. A database another role
 * of the same project holds is moved to this user (Postgres: its ownership and every object in it,
 * in one transaction inside it; MySQL: the other user's grants on it, its scratch databases and its
 * session copies revoked). That is the attachment's own user before each database had its own
 * (migration 89), or a user a crashed attach left; running it again after a failure finishes what
 * the failure stopped.
 */
export interface ProjectGrant {
  user: string;
  password: string;
  databases: ReadonlyArray<string>;
}

/*
 * What a drop of some of an attachment's databases is given (dropDatabases):
 *  - databases: the names to drop, each with its scratch databases and session copies (any database
 *    whose name extends it with `_`)
 *  - keep: the attachment's own names that stay (the ones it keeps, and the ones the same edit adds).
 *    One of them is never dropped, and neither is a database whose most specific owner among
 *    `databases` and `keep` is one of them: removing `shop` from [shop, shop_test] keeps shop_test
 *    and shop_test_t1 and drops shop_t1, and removing `shop_test` from it drops shop_test_t1.
 */
export interface DropGrant {
  user: string;
  databases: ReadonlyArray<string>;
  keep: ReadonlyArray<string>;
}

// Whether `name` is `base` or one of its scratch databases (`base` plus `_` and more).
export const isOrExtends = (name: string, base: string): boolean =>
  name === base || name.startsWith(`${base}_`);

/*
 * Of `candidates` (the databases a server holds that the drop could reach), the ones it drops, by
 * the rule DropGrant describes: each goes to its most specific owner (the longest of `databases`
 * and `keep` it is or extends), so one is dropped only when that owner is a name being dropped.
 * Pure, so the rule is tested without a server; every definition's dropDatabases decides with it.
 * What a server offers as candidates is the definition's: every schema on MySQL, and on Postgres
 * the named databases that exist plus the ones the project's role owns.
 */
export const databasesToDrop = (
  grant: Pick<DropGrant, 'databases' | 'keep'>,
  candidates: ReadonlyArray<string>,
): Array<string> =>
  [...new Set(candidates)].filter((name) => {
    const owner = [...grant.databases, ...grant.keep]
      .filter((base) => isOrExtends(name, base))
      .reduce<string | null>(
        (best, base) => (best === null || base.length > best.length ? base : best),
        null,
      );
    return owner !== null && grant.databases.includes(owner) && !grant.keep.includes(owner);
  });

// The values a project's environment can take from a service: what a client connects with.
export interface ExposedValues {
  host: string;
  port: number;
  user: string;
  password: string;
  // the first database, or '' for a service with no databases
  database: string;
  url: string;
}

// What provision found and did, for the caller's log and for the tests of its idempotence.
export interface ProvisionReport {
  userCreated: boolean;
  databasesCreated: ReadonlyArray<string>;
}

/*
 * One database-level grant of a user: `on` as the server holds it (MySQL's mysql.db `Db`, a LIKE
 * pattern: `shop\_a`, or `shop\_a\_%` for the scratch grant) and `name`, the database it is on
 * (shop_a for both), or null for a pattern no hub statement writes.
 */
export interface ServerGrant {
  on: string;
  name: string | null;
}

/*
 * What a server holds that an attach or an edit could change, read before it provisions and again
 * after (madeByAttempt.ts): every database, system ones included; whether the project's user
 * exists; and the user's database-level grants (MySQL's; Postgres's role owns its databases and
 * Dragonfly has none, so theirs are empty).
 */
export interface ServerSnapshot {
  databases: ReadonlyArray<string>;
  userExists: boolean;
  grants: ReadonlyArray<ServerGrant>;
}

/*
 * What one failed attempt takes back (madeByAttempt.ts): exactly these databases, each by its own
 * name and never a scratch database of one (on Postgres only one the project's role owns), these
 * grants revoked and these given back (a provision that moved a database to its own user revoked
 * them), then the user dropped when `dropUser` is set. Missing ones are skipped.
 */
export interface Reversal {
  user: string;
  // with dropUser: the user that what this user was given (a database it was provisioned for that
  // another user of the project held) goes back to before it is dropped (Postgres's ownership;
  // MySQL's grants are given back as `regrant` of that user's own attempt)
  returnTo?: string;
  databases: ReadonlyArray<string>;
  revoke: ReadonlyArray<ServerGrant>;
  regrant: ReadonlyArray<ServerGrant>;
  dropUser: boolean;
}

// A variable an attachment is made with: its default name and the value it carries.
export interface DefaultEnvEntry {
  carries: EnvValueKind;
  envName: string;
}

// The variables a service with databases gets by default (docs/services.md): the project's
// connection, and the instance's admin (its superuser) for a test suite that makes users.
export const DATABASE_ENV: ReadonlyArray<DefaultEnvEntry> = [
  { carries: 'host', envName: 'DB_HOST' },
  { carries: 'port', envName: 'DB_PORT' },
  { carries: 'user', envName: 'DB_USER' },
  { carries: 'password', envName: 'DB_PASSWORD' },
  { carries: 'database', envName: 'DB_NAME' },
  { carries: 'url', envName: 'DATABASE_URL' },
  { carries: 'adminUser', envName: 'DB_ADMIN_USER' },
  { carries: 'adminPassword', envName: 'DB_ADMIN_PASSWORD' },
];

/*
 * The value one variable carries. The connection kinds come from exposedValues; the admin kinds
 * are the instance's own superuser, the same for every database of the attachment: its name, and
 * the password its container was made with (null where the caller has none to give, a preview).
 */
export const valueOf = (
  values: ExposedValues,
  admin: { user: string; password: string | null },
  carries: EnvValueKind,
): string | null => {
  if (carries === 'adminUser') return admin.user;
  if (carries === 'adminPassword') return admin.password;
  return String(values[carries]);
};

export interface ServiceDefinition {
  // the catalog key, stored in serviceSettings and serviceInstances: lowercase, no spaces
  name: string;
  label: string;
  // the official image repository; every image is `${repository}:${tagOf(version)}`, and no other
  repository: string;
  // the registry that repository is on, where an allowed version's tag is looked up (imageTags.ts)
  imageRegistry: ImageRegistry;
  // a version as the owner writes it (a tag of the repository, or what maps to one) -> the tag
  tagOf: (version: string) => string;
  // the newest major version: what is allowed when the owner has chosen none
  defaultVersions: ReadonlyArray<string>;
  // the port the service listens on inside its container
  containerPort: number;
  // where its data lives in the container for a version; the instance's volume is mounted there
  dataPath: (version: string) => string;
  dataInMemoryMb?: number;
  // whether a client of this version must connect over TLS (MySQL 8 and later: a first login under
  // caching_sha2_password fails without it); the admin connection and the exposed values follow it
  clientTls: (version: string) => boolean;
  // the memory the service is sized for, through its own flags (the daemon cannot cap a container)
  memoryMb: number;
  // the size of the container's /dev/shm in MB, for a service that keeps shared memory there
  // (Postgres, for parallel queries); a service that does not leaves this out and gets the
  // daemon's default
  sharedMemoryMb?: number;
  // the container's command: the sizing flags and anything else the service needs
  command: (memoryMb: number) => Array<string>;
  // the admin user the image makes (the superuser a project's admin variables carry), and the
  // environment variable it reads its password from
  adminUser: string;
  adminPasswordEnv: string;
  healthcheck: HealthcheckConfig;
  // whether a container log line is the service answering the health check's own probes (Postgres
  // logs a FATAL line for every probe it refuses while it recovers), so the log lines shown for a
  // start leave it out; a service that logs nothing for a probe leaves this out
  isProbeNoise?: (line: string) => boolean;
  // whether a container log line can carry a value somebody sent the service (Postgres writes the
  // text of a failed statement, and the key or parameter values of a failed row, on lines of their
  // own), so the log lines shown for a start leave it out; a service that echoes nothing leaves
  // this out
  echoesUserData?: (line: string) => boolean;
  // a user or database name this service accepts; checked before any statement uses one
  namePattern: RegExp;
  // creates the project's user and databases, or brings them up to date; safe to call any number of
  // times, and called on every start
  provision: (admin: AdminTarget, grant: ProjectGrant) => Promise<ProvisionReport>;
  // what the server holds that an attempt could change (ServerSnapshot); reads only
  snapshot: (admin: AdminTarget, user: string) => Promise<ServerSnapshot>;
  // takes back exactly what a failed attempt made (Reversal); also how a removed database's user
  // goes (a Reversal with no databases and dropUser set)
  revert: (admin: AdminTarget, reversal: Reversal) => Promise<void>;
  exposedValues: (
    address: { host: string; port: number; version: string },
    grant: Pick<ProjectGrant, 'user' | 'password'> & { database: string },
  ) => ExposedValues;
  // whether a project names databases on it (Dragonfly has none to name)
  hasDatabases: boolean;
  // whether two database names of one attachment overlap, so one database user's grant would reach
  // another's database (MySQL's scratch grant `<name>\_%`)
  namesCollide: (a: string, b: string) => boolean;
  // every database the server holds, system ones included (the sweep of ended sessions' copies)
  listDatabases: (admin: AdminTarget) => Promise<Array<string>>;
  // drops these databases of the user (a session's copies, a database an edit removes) and their
  // scratch databases, by databasesToDrop's rule; the user stays. Missing ones are skipped. Answers
  // the names it dropped.
  dropDatabases: (admin: AdminTarget, grant: DropGrant) => Promise<Array<string>>;
  // the variables an attachment gets by default, in the order the dialog lists them
  defaultEnv: ReadonlyArray<DefaultEnvEntry>;
  // what a client library must be told to connect to this version, as sentences
  notes: (version: string) => Array<string>;
}

/*
 * How long one admin connection's work may take, connecting included, before it is abandoned
 * (adminDeadline), and how long one statement may wait for a lock: the attachments run this work
 * under a project's lock, which that project's launches queue behind, and MySQL's own lock wait
 * defaults to a year (a client holding a table lock would make a DROP DATABASE hang for good).
 */
export const ADMIN_WORK_MS = 30_000;
export const ADMIN_LOCK_WAIT_SECONDS = 5;

/*
 * How long opening an admin connection keeps trying while the server does not accept connections
 * on the address the hub uses, and how long it waits between tries. The container's health check
 * runs inside the container, so `healthy` does not prove that the published address (the services
 * host's port forwarder) already reaches the server; the wait is on that address itself. A server
 * that answers at the first try costs nothing. Separate from ADMIN_WORK_MS, which starts once the
 * connection is open.
 */
export const ADMIN_CONNECT_WAIT_MS = 60_000;
export const ADMIN_CONNECT_POLL_MS = 500;

/*
 * Runs one admin connection's work within ADMIN_WORK_MS, closing the connection when the time runs
 * out (`close`, which must end the work's statement in flight) and throwing an error that names
 * the service and holds nothing of a statement.
 */
export const adminDeadline = async <T>(
  label: string,
  work: Promise<T>,
  close: () => Promise<void>,
): Promise<T> => {
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const expired = new Promise<never>((_resolve, reject) => {
    timers.push(
      setTimeout(() => {
        close().catch(() => undefined);
        reject(new Error(`${label} did not finish within ${ADMIN_WORK_MS / 1000} s`));
      }, ADMIN_WORK_MS),
    );
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    for (const timer of timers) clearTimeout(timer);
  }
};

// A password of 24 random bytes, base64url: safe in a URL, an environment variable and SQL quotes.
export const generatePassword = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url');

// Throws when a user or database name is not one the service accepts.
export const checkNames = (definition: ServiceDefinition, names: ReadonlyArray<string>): void => {
  for (const name of names) {
    if (!definition.namePattern.test(name)) {
      throw new Error(`${definition.label} cannot use the name "${name}"`);
    }
  }
};

const PASSWORD = /^[A-Za-z0-9_-]{16,128}$/;

/*
 * A password as a SQL string literal, for the statements that take no bind parameters (CREATE ROLE
 * ... PASSWORD, CREATE USER ... IDENTIFIED BY). Only a password of generatePassword's alphabet is
 * accepted, so no quote or backslash (which MySQL reads as an escape) can reach the statement.
 */
export const passwordLiteral = (password: string): string => {
  if (!PASSWORD.test(password)) {
    throw new Error('A service password must be 16 to 128 characters of A-Z, a-z, 0-9, _ and -');
  }
  return `'${password}'`;
};
