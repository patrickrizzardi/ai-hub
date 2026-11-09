import type { HealthcheckConfig } from './daemon';
import type { ImageRegistry } from './imageTags';
import type { EnvValueKind } from '../../../shared/validation/ServiceAttachment';
import type { ServiceIsolation } from '../../../shared/validation/Services';

/*
 * What a service is to the hub (docs/services.md, "The catalog and the settings"): one definition
 * per service, in definitions/, listed once in registry.ts. Everything that differs between
 * Postgres, MySQL and Dragonfly lives here, so the instance lifecycle (instances.ts) never names a
 * service. A fourth service is one file implementing this interface and one line in the registry.
 *
 * The instance's admin password is generated when its container is created and lives only in that
 * container's environment, which only the hub can read (the daemon's socket is the hub's alone);
 * a wipe makes a new container and a new password with the new volume. A project's users and
 * passwords (one per database) are not the instance's: the caller (the attachments,
 * docs/services.md) passes each to provision on every start, so a wiped volume comes back with the
 * project's users and empty databases.
 */

// Where the hub reaches a running instance, and as whom.
export interface AdminTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  version: string;
}

/*
 * One user on an instance and the databases it owns: an attachment's first database with the
 * attachment's own user, each other database with a user of its own (names.ts), or a Dragonfly
 * attachment's one user with none. Names are checked by the definition (namePattern) before any
 * statement uses them.
 *  - user: unique to it on the instance and never made from a database name (the attachments
 *    derive it from the project id and the database row's id), since provision brings an existing
 *    user's password up to date: two databases or projects that reached one name would share a
 *    user.
 *  - reserved: the databases other grants own on the same instance (only a shared-instance service
 *    has any; the attachments pass the rest none). Provision refuses a database that collides with
 *    one (namesCollide in definitions/mysql.ts), and deprovision never drops one, nor a scratch
 *    database of one.
 *  - startOver: set by an attach, when no attachment owns the user yet. A user that exists then is
 *    a crash's orphan, and once the new grants are in place every other grant it holds is revoked,
 *    so a grant on a database the project no longer owns (a scratch pattern among them) never comes
 *    back to life with the new password and reaches a name another project attaches later. The
 *    revoke comes last so a provision that fails midway leaves the orphan its old grants, and its
 *    data stays the project's to take back. A shared-instance service honours it; on an instance of
 *    the project's own there is no other project to reach. On a shared server it also revokes,
 *    on the names this user now owns, the grants of the project's other users (a crash's stray
 *    per-database user, whose password nobody holds).
 *  - takeOver: what another user of the same attachment (`from`, the attachment's own user) holds
 *    of `databases` moves to this user: each of those names and every database extending one with
 *    `_` whose most specific owner among `databases` and `keep` is one of `databases`
 *    (databasesToDrop's rule). On Postgres the database's ownership and every object in it move;
 *    on MySQL `from`'s grants on those names are revoked (this user's own are made above). Nothing
 *    happens when `from` holds none of them, so the attachments pass it on every provision of a
 *    database that is not the first, which is how a database that once shared the attachment's
 *    user (before databases had their own) comes to its own, and stays there.
 */
export interface ProjectGrant {
  user: string;
  password: string;
  databases: ReadonlyArray<string>;
  reserved: ReadonlyArray<string>;
  startOver?: boolean;
  takeOver?: { from: string; databases: ReadonlyArray<string>; keep: ReadonlyArray<string> };
}

/*
 * What a shared server's detach drops: every database of the attachment (with its scratch databases
 * and session copies, by databasesToDrop's rule; none of `reserved`, nor one that extends one of
 * them) and every user of the attachment.
 */
export interface Deprovision {
  users: ReadonlyArray<string>;
  databases: ReadonlyArray<string>;
  reserved: ReadonlyArray<string>;
}

/*
 * What a drop of some of an attachment's databases is given (dropDatabases):
 *  - databases: the names to drop, each with its scratch databases and session copies (any database
 *    whose name extends it with `_`)
 *  - keep: the attachment's own names that stay (the ones it keeps, and the ones the same edit adds).
 *    One of them is never dropped, and neither is a database whose most specific owner among
 *    `databases` and `keep` is one of them: removing `shop` from [shop, shop_test] keeps shop_test
 *    and shop_test_t1 and drops shop_t1, and removing `shop_test` from it drops shop_test_t1.
 *  - reserved: the databases other attachments own on the instance; none is dropped, nor any that
 *    extends one, a name to drop included.
 */
export interface DropGrant {
  user: string;
  databases: ReadonlyArray<string>;
  keep: ReadonlyArray<string>;
  reserved: ReadonlyArray<string>;
}

// Whether `name` is `base` or one of its scratch databases (`base` plus `_` and more).
export const isOrExtends = (name: string, base: string): boolean =>
  name === base || name.startsWith(`${base}_`);

/*
 * Of `candidates` (the databases a server holds that the drop could reach), the ones it drops, by
 * the rule DropGrant describes: a name another attachment owns or extends is spared, and the rest
 * go to their most specific owner (the longest of `databases` and `keep` they are or extend), so
 * one is dropped only when that owner is a name being dropped. Pure, so the rule is tested without
 * a server; every definition's dropDatabases, and MySQL's deprovision (the only one), decide with
 * it. What a server offers as candidates is the definition's: every schema on MySQL, and on
 * Postgres the named databases that exist plus the ones the project's role owns.
 */
export const databasesToDrop = (
  grant: Pick<DropGrant, 'databases' | 'keep' | 'reserved'>,
  candidates: ReadonlyArray<string>,
): Array<string> =>
  [...new Set(candidates)].filter((name) => {
    if (grant.reserved.some((other) => isOrExtends(name, other))) return false;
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
 * grants revoked and these given back (an attach's startOver revoked them), then the user dropped
 * when `dropUser` is set. Missing ones are skipped.
 */
export interface Reversal {
  user: string;
  // with dropUser: the user that what this user took over (ProjectGrant takeOver) goes back to
  // before it is dropped (Postgres's ownership; MySQL's grants are given back as `regrant` of that
  // user's own attempt)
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

// The six variables a service with databases gets by default (docs/services.md).
export const DATABASE_ENV: ReadonlyArray<DefaultEnvEntry> = [
  { carries: 'host', envName: 'DB_HOST' },
  { carries: 'port', envName: 'DB_PORT' },
  { carries: 'user', envName: 'DB_USER' },
  { carries: 'password', envName: 'DB_PASSWORD' },
  { carries: 'database', envName: 'DB_NAME' },
  { carries: 'url', envName: 'DATABASE_URL' },
];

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
  // whether a client of this version must connect over TLS (MySQL 8 and later: a first login under
  // caching_sha2_password fails without it); the admin connection and the exposed values follow it
  clientTls: (version: string) => boolean;
  isolation: ServiceIsolation;
  // the memory the service is sized for, through its own flags (the daemon cannot cap a container)
  memoryMb: number;
  // the container's command: the sizing flags and anything else the service needs
  command: (memoryMb: number) => Array<string>;
  // the admin user the image makes, and the environment variable it reads its password from
  adminUser: string;
  adminPasswordEnv: string;
  healthcheck: HealthcheckConfig;
  // a user or database name this service accepts; checked before any statement uses one
  namePattern: RegExp;
  // creates the project's user and databases, or brings them up to date; safe to call any number of
  // times, and called on every start
  provision: (admin: AdminTarget, grant: ProjectGrant) => Promise<ProvisionReport>;
  // a shared server's: drops the attachment's databases, their scratch databases and every one of
  // its users (Deprovision); missing ones are skipped. A detach from an instance of the project's
  // own removes the instance whole, so those services have none.
  deprovision?: (admin: AdminTarget, grant: Deprovision) => Promise<void>;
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
  // whether two database names on one instance overlap, so one grant or drop would reach the other
  namesCollide: (a: string, b: string) => boolean;
  // every database the server holds, system ones included: what a shared server already has
  listDatabases: (admin: AdminTarget) => Promise<Array<string>>;
  // a shared server's: per database named, the users a database-level grant reaches it for (one
  // that names it, or a pattern that matches it), so an attach can tell its own project's orphan
  // (a crash between the provision and the rows) from another's leftover
  granteesOf?: (
    admin: AdminTarget,
    databases: ReadonlyArray<string>,
  ) => Promise<Map<string, Array<string>>>;
  // drops these databases of the user (a session's copies, a database an edit removes) and their
  // scratch databases, by databasesToDrop's rule, and on a shared server revokes every grant of the
  // user on each name and on any name that extends it, whether its database is still there or not
  // (so a name another project attaches later is not reached); the user stays. Missing ones are
  // skipped. Answers the names it dropped.
  dropDatabases: (admin: AdminTarget, grant: DropGrant) => Promise<Array<string>>;
  // a shared server's: the names the user holds a database-level grant on, scratch patterns read as
  // their name (`shop\_%` as shop), whether the database exists or not; for a sweep that must reach
  // the grants of a copy its agent already dropped
  grantedTo?: (admin: AdminTarget, user: string) => Promise<Array<string>>;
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
