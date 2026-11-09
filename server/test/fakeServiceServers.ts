import { checkNames, databasesToDrop } from '../modules/services/definition';
import type { AdminTarget, Deprovision, ServiceDefinition } from '../modules/services/definition';
import { dragonfly } from '../modules/services/definitions/dragonfly';
import { mysql } from '../modules/services/definitions/mysql';
import { postgres } from '../modules/services/definitions/postgres';
import { projectOfUser } from '../modules/services/names';
import { createRegistry } from '../modules/services/registry';
import type { Registry } from '../modules/services/registry';

/*
 * The database servers behind the services, faked at their wire: the suite runs no MySQL or
 * Dragonfly and cannot reach an instance's published port, so each catalog definition keeps its
 * names, patterns, defaults and exposed values but provisions into an in-memory server per
 * published port, with what the real ones do (users with passwords, databases, IF NOT EXISTS, a
 * shared server's collision refusal, the drop's rule, definition.ts databasesToDrop, which every
 * real definition decides with, over the candidates the real one offers it: every schema on MySQL,
 * and on Postgres only the named databases that exist and those the project's role owns, so a
 * database the admin made, `owners` unset, is never a Postgres drop's; the snapshot and the revert
 * of madeByAttempt.ts, the revert dropping exact names, on Postgres only the role's). The SQL each real definition
 * sends is proven against real servers by services-provision.test.ts (Postgres) and
 * scripts/services-smoke.ts (all three).
 *
 * `failNext` makes the next provision on any server throw the given message, with `$PASSWORD`
 * replaced by the password it was handed, as a server that echoes a statement would; with `after`
 * set it throws only once the user and the databases are made, as a server that refuses a later
 * grant would, so what a failed attach leaves on the server is seen. `failFor` makes every
 * provision of one user throw, standing for a server that keeps refusing one project;
 * `afterProvision`, once set, runs once after the next provision succeeds (a change another writer
 * makes between an attach's provision and its rows), and `beforeDeprovision` once before the next
 * drop of a user (what runs while a detach holds its locks), `beforeDrop` once before the next
 * drop of databases that keeps the user, and `failDrop` names databases whose drop, or whose
 * user's drop, throws (a client holding a lock on it), the ones before it in the drop's order
 * already gone. `failCreate` names databases whose creation throws (a lock wait), the ones
 * before it in the provision made and granted, as a real provision that stops midway leaves them.
 * `ownedBy` records a database as one the project's role made (an agent's scratch database on
 * Postgres). `wipe`
 * empties one server, standing for a wiped volume or Dragonfly's restart. Each server keeps the
 * grants a provision made (`grants`), as MySQL's mysql.db does: each on a database name, and like
 * the real scratch grant reaching that name's scratch databases too (`reaches`). A grant outlives
 * the drop of its database, as MySQL's does; it goes with its user's drop, with a provision that
 * starts the user over (`startOver`, once the new grants are made, as MySQL's provision revokes
 * last), or with a drop of the name that owns it (the drop's rule), as MySQL's dropDatabases
 * revokes them.
 */

export interface FakeServer {
  users: Map<string, string>;
  databases: Set<string>;
  // database name granted -> the users granted it (and its scratch databases)
  grants: Map<string, Set<string>>;
  // database -> the role that made it (Postgres's owner); unset for one the admin made
  owners: Map<string, string>;
}

// Records databases as made by a project's role, as its agent would make scratch databases.
export const ownedBy = (server: FakeServer, user: string, ...names: Array<string>): void => {
  for (const name of names) {
    server.databases.add(name);
    server.owners.set(name, user);
  }
};

// The users a grant reaches `database` for: one on it, or on a name it is a scratch database of.
export const granteesOn = (server: FakeServer, database: string): Array<string> => [
  ...new Set(
    [...server.grants].flatMap(([granted, users]) =>
      database === granted || database.startsWith(`${granted}_`) ? [...users] : [],
    ),
  ),
];

/*
 * Each named database made the user's alone, whatever held it (definition.ts ProjectGrant):
 * Postgres's ownership, and every grant another user of the same project holds on it, its scratch
 * databases or its session copies.
 */
const serveDatabases = (
  server: FakeServer,
  grant: { user: string; databases: ReadonlyArray<string> },
): void => {
  const project = projectOfUser(grant.user);
  for (const name of grant.databases) {
    server.owners.set(name, grant.user);
    for (const [granted, users] of server.grants) {
      if (granted !== name && !granted.startsWith(`${name}_`)) continue;
      for (const other of [...users]) {
        if (other !== grant.user && project !== null && projectOfUser(other) === project) {
          users.delete(other);
        }
      }
    }
  }
};

export interface FakeServers {
  registry: Registry;
  at: (port: number) => FakeServer;
  wipe: (port: number) => void;
  failNext: { message: string | null; after?: boolean };
  failFor: Set<string>;
  afterProvision: { run: (() => Promise<void>) | null };
  beforeDeprovision: { run: (() => Promise<void>) | null };
  beforeDrop: { run: (() => Promise<void>) | null };
  failDrop: Set<string>;
  failCreate: Set<string>;
  provisions: Array<{ port: number; user: string; databases: ReadonlyArray<string> }>;
}

export const createFakeServers = (): FakeServers => {
  const servers = new Map<number, FakeServer>();
  const failNext: FakeServers['failNext'] = { message: null };
  const failFor = new Set<string>();
  const afterProvision: FakeServers['afterProvision'] = { run: null };
  const beforeDeprovision: FakeServers['beforeDeprovision'] = { run: null };
  const beforeDrop: FakeServers['beforeDrop'] = { run: null };
  const failDrop = new Set<string>();
  const failCreate = new Set<string>();
  const provisions: FakeServers['provisions'] = [];
  const at = (port: number): FakeServer => {
    const found = servers.get(port);
    if (found !== undefined) return found;
    const made: FakeServer = {
      users: new Map(),
      databases: new Set(['mysql', 'sys']),
      grants: new Map(),
      owners: new Map(),
    };
    servers.set(port, made);
    return made;
  };
  const fake = (definition: ServiceDefinition): ServiceDefinition => ({
    ...definition,
    provision: async (admin: AdminTarget, grant) => {
      checkNames(definition, [grant.user, ...grant.databases]);
      const refuse = (): void => {
        if (failFor.has(grant.user)) throw new Error(`${grant.user} is refused`);
        if (failNext.message === null) return;
        const message = failNext.message.replaceAll('$PASSWORD', grant.password);
        failNext.message = null;
        failNext.after = false;
        throw new Error(message);
      };
      if (failNext.after !== true) refuse();
      for (const database of grant.databases) {
        const other = grant.reserved.find((name) => definition.namesCollide(database, name));
        if (other !== undefined) throw new Error(`"${database}" overlaps "${other}"`);
      }
      const server = at(admin.port);
      provisions.push({ port: admin.port, user: grant.user, databases: [...grant.databases] });
      const userCreated = !server.users.has(grant.user);
      server.users.set(grant.user, grant.password);
      const databasesCreated = grant.databases.filter((name) => !server.databases.has(name));
      for (const name of grant.databases) {
        if (failCreate.has(name)) throw new Error(`Lock wait timeout creating "${name}"`);
        if (!server.databases.has(name)) server.owners.set(name, grant.user);
        server.databases.add(name);
        server.grants.set(name, new Set([...(server.grants.get(name) ?? []), grant.user]));
      }
      refuse();
      serveDatabases(server, grant);
      // an orphan's other grants go once the new ones are in place
      if (!userCreated && grant.startOver === true) {
        for (const [name, users] of server.grants) {
          if (!grant.databases.includes(name)) users.delete(grant.user);
        }
      }
      const after = afterProvision.run;
      afterProvision.run = null;
      if (after !== null) await after();
      return { userCreated, databasesCreated };
    },
    ...(definition.deprovision === undefined
      ? {}
      : {
          deprovision: async (admin: AdminTarget, grant: Deprovision) => {
            const before = beforeDeprovision.run;
            beforeDeprovision.run = null;
            if (before !== null) await before();
            const server = at(admin.port);
            for (const name of databasesToDrop({ ...grant, keep: [] }, [...server.databases])) {
              if (failDrop.has(name)) throw new Error(`"${name}" is locked`);
              server.databases.delete(name);
              server.grants.delete(name);
            }
            for (const user of grant.users) {
              server.users.delete(user);
              for (const users of server.grants.values()) users.delete(user);
            }
            return Promise.resolve();
          },
        }),
    dropDatabases: async (admin, grant) => {
      const before = beforeDrop.run;
      beforeDrop.run = null;
      if (before !== null) await before();
      const server = at(admin.port);
      // what the real definition offers its rule: every schema on MySQL; on Postgres the named
      // databases there and those the role owns
      const candidates =
        definition.name === 'postgres'
          ? [...server.databases].filter(
              (name) => grant.databases.includes(name) || server.owners.get(name) === grant.user,
            )
          : [...server.databases];
      const dropped = databasesToDrop(grant, candidates);
      for (const name of dropped) {
        if (failDrop.has(name)) throw new Error(`"${name}" is locked`);
        server.databases.delete(name);
        server.owners.delete(name);
      }
      // the user stays, its grants on every name a dropped one owns revoked, database or not
      const owner = { databases: grant.databases, keep: grant.keep, reserved: [] };
      for (const [name, users] of server.grants) {
        if (databasesToDrop(owner, [name]).length > 0) users.delete(grant.user);
      }
      return Promise.resolve(dropped);
    },
    snapshot: async (admin, user) => {
      const server = at(admin.port);
      return Promise.resolve({
        databases: definition.hasDatabases ? [...server.databases] : [],
        userExists: server.users.has(user),
        grants:
          definition.isolation === 'shared-instance'
            ? [...server.grants].flatMap(([name, users]) =>
                users.has(user) ? [{ on: name, name }] : [],
              )
            : [],
      });
    },
    revert: async (admin, reversal) => {
      const server = at(admin.port);
      for (const { on } of reversal.regrant) {
        server.grants.set(on, new Set([...(server.grants.get(on) ?? []), reversal.user]));
      }
      for (const { on } of reversal.revoke) server.grants.get(on)?.delete(reversal.user);
      for (const name of reversal.databases) {
        if (definition.name === 'postgres' && server.owners.get(name) !== reversal.user) continue;
        if (failDrop.has(name)) throw new Error(`"${name}" is locked`);
        server.databases.delete(name);
        server.owners.delete(name);
      }
      if (reversal.dropUser) {
        // what it took over goes back first (Postgres's ownership)
        if (reversal.returnTo !== undefined) {
          for (const [name, owner] of server.owners) {
            if (owner === reversal.user) server.owners.set(name, reversal.returnTo);
          }
        }
        server.users.delete(reversal.user);
        for (const users of server.grants.values()) users.delete(reversal.user);
      }
      return Promise.resolve();
    },
    listDatabases: async (admin) => Promise.resolve([...at(admin.port).databases]),
    ...(definition.granteesOf === undefined
      ? {}
      : {
          granteesOf: async (admin: AdminTarget, databases: ReadonlyArray<string>) =>
            Promise.resolve(
              new Map(databases.map((name) => [name, granteesOn(at(admin.port), name)])),
            ),
          grantedTo: async (admin: AdminTarget, user: string) =>
            Promise.resolve(
              [...at(admin.port).grants].flatMap(([name, users]) =>
                users.has(user) ? [name] : [],
              ),
            ),
        }),
  });
  return {
    registry: createRegistry([fake(postgres), fake(mysql), fake(dragonfly)]),
    at,
    wipe: (port) => servers.delete(port),
    failNext,
    failFor,
    afterProvision,
    beforeDeprovision,
    beforeDrop,
    failDrop,
    failCreate,
    provisions,
  };
};
