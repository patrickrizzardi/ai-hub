import { checkNames } from '../modules/services/definition';
import type { AdminTarget, ServiceDefinition } from '../modules/services/definition';
import { dragonfly } from '../modules/services/definitions/dragonfly';
import { databasesToDrop, mysql } from '../modules/services/definitions/mysql';
import { postgres } from '../modules/services/definitions/postgres';
import { createRegistry } from '../modules/services/registry';
import type { Registry } from '../modules/services/registry';

/*
 * The database servers behind the services, faked at their wire: the suite runs no MySQL or
 * Dragonfly and cannot reach an instance's published port, so each catalog definition keeps its
 * names, patterns, defaults and exposed values but provisions into an in-memory server per
 * published port, with what the real ones do (users with passwords, databases, IF NOT EXISTS, a
 * shared server's collision refusal, MySQL's scratch-aware drop). The SQL each real definition
 * sends is proven against real servers by services-provision.test.ts (Postgres) and
 * scripts/services-smoke.ts (all three).
 *
 * `failNext` makes the next provision on any server throw the given message, with `$PASSWORD`
 * replaced by the password it was handed, as a server that echoes a statement would; `wipe` empties
 * one server, standing for a wiped volume or Dragonfly's restart.
 */

export interface FakeServer {
  users: Map<string, string>;
  databases: Set<string>;
}

export interface FakeServers {
  registry: Registry;
  at: (port: number) => FakeServer;
  wipe: (port: number) => void;
  failNext: { message: string | null };
  provisions: Array<{ port: number; user: string; databases: ReadonlyArray<string> }>;
}

export const createFakeServers = (): FakeServers => {
  const servers = new Map<number, FakeServer>();
  const failNext = { message: null as string | null };
  const provisions: FakeServers['provisions'] = [];
  const at = (port: number): FakeServer => {
    const found = servers.get(port);
    if (found !== undefined) return found;
    const made: FakeServer = { users: new Map(), databases: new Set(['mysql', 'sys']) };
    servers.set(port, made);
    return made;
  };
  const fake = (definition: ServiceDefinition): ServiceDefinition => ({
    ...definition,
    provision: async (admin: AdminTarget, grant) => {
      checkNames(definition, [grant.user, ...grant.databases]);
      if (failNext.message !== null) {
        const message = failNext.message.replaceAll('$PASSWORD', grant.password);
        failNext.message = null;
        throw new Error(message);
      }
      for (const database of grant.databases) {
        const other = grant.reserved.find((name) => definition.namesCollide(database, name));
        if (other !== undefined) throw new Error(`"${database}" overlaps "${other}"`);
      }
      const server = at(admin.port);
      provisions.push({ port: admin.port, user: grant.user, databases: [...grant.databases] });
      const userCreated = !server.users.has(grant.user);
      server.users.set(grant.user, grant.password);
      const databasesCreated = grant.databases.filter((name) => !server.databases.has(name));
      for (const name of grant.databases) server.databases.add(name);
      return Promise.resolve({ userCreated, databasesCreated });
    },
    deprovision: async (admin, grant) => {
      const server = at(admin.port);
      for (const name of databasesToDrop(grant.databases, [...server.databases], grant.reserved)) {
        server.databases.delete(name);
      }
      server.users.delete(grant.user);
      return Promise.resolve();
    },
    dropDatabases: async (admin, grant) => {
      const server = at(admin.port);
      for (const name of databasesToDrop(grant.databases, [...server.databases], grant.reserved)) {
        server.databases.delete(name);
      }
      return Promise.resolve();
    },
    listDatabases: async (admin) => Promise.resolve([...at(admin.port).databases]),
  });
  return {
    registry: createRegistry([fake(postgres), fake(mysql), fake(dragonfly)]),
    at,
    wipe: (port) => servers.delete(port),
    failNext,
    provisions,
  };
};
