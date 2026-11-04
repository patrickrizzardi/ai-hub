import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { serverConfig } from '../database/admin';
import { generatePassword, passwordLiteral } from '../modules/services/definition';
import type { AdminTarget, ProjectGrant } from '../modules/services/definition';
import { dragonfly } from '../modules/services/definitions/dragonfly';
import { mysql } from '../modules/services/definitions/mysql';
import { postgres } from '../modules/services/definitions/postgres';
import { scratchName } from './template-database';

/*
 * A project's user and databases on a service (definitions/*.ts provision). High tier: what one
 * project's agent can reach, and whether a wiped volume comes back usable. Postgres runs against
 * the real compose Postgres the suite uses (its admin, a scratch-named role and databases the
 * suite's sweep drops later, template-database.ts); MySQL and Dragonfly provisioning runs for real
 * in scripts/services-smoke.ts, against services-host, which the suite does not start. The name and
 * password checks below run before any statement, for all three.
 */

const admin = (): AdminTarget => {
  const config = serverConfig();
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    version: '16',
  };
};

const loginWorks = async (grant: ProjectGrant, database: string): Promise<boolean> => {
  const { host, port } = admin();
  const sql = new SQL({
    adapter: 'postgres',
    hostname: host,
    port,
    username: grant.user,
    password: grant.password,
    database,
    max: 1,
    connectionTimeout: 5,
  });
  try {
    await sql`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await sql.close();
  }
};

describe('Postgres provisioning', () => {
  // High tier (idempotence and the wiped-volume path). Bug caught: a second provision that fails on
  // what the first made (duplicate role or database) or makes it again; a fresh server (a wiped
  // volume) that does not get the role and the database back; a database added to the grant later
  // that is not created; a project user that cannot log in to its own database.
  test('the first run creates, the second changes nothing, a new database is added', async () => {
    const user = scratchName();
    const grant: ProjectGrant = { user, password: generatePassword(), databases: [user] };
    expect(await postgres.provision(admin(), grant)).toEqual({
      userCreated: true,
      databasesCreated: [user],
    });
    expect(await postgres.provision(admin(), grant)).toEqual({
      userCreated: false,
      databasesCreated: [],
    });
    expect(await loginWorks(grant, user)).toBe(true);
    const more = { ...grant, databases: [user, `${user}_b`] };
    expect(await postgres.provision(admin(), more)).toEqual({
      userCreated: false,
      databasesCreated: [`${user}_b`],
    });
  });

  // High tier. Bug caught: a provision on every start that keeps the old password (the attachment's
  // sealed one changed), so the project's environment carries one the server refuses.
  test('a changed password replaces the old one', async () => {
    const user = scratchName();
    const first: ProjectGrant = { user, password: generatePassword(), databases: [] };
    await postgres.provision(admin(), first);
    const second = { ...first, password: generatePassword() };
    expect(await postgres.provision(admin(), second)).toEqual({
      userCreated: false,
      databasesCreated: [],
    });
    expect([await loginWorks(first, 'postgres'), await loginWorks(second, 'postgres')]).toEqual([
      false,
      true,
    ]);
  });
});

describe('names and passwords', () => {
  // High tier (untrusted input reaching SQL with no bind parameters). Bug caught: a user, database
  // or password that ends a quoted identifier or literal, takes the server's own admin or system
  // names, or runs past the server's limit, reaching a statement.
  const grant = (user: string, database: string, password = generatePassword()): ProjectGrant => ({
    user,
    password,
    databases: [database],
  });
  test.each([
    ['postgres', 'shop', 'shop', true],
    ['postgres', 'shop"; DROP ROLE x; --', 'shop', false],
    ['postgres', 'postgres', 'shop', false],
    ['postgres', 'shop', 'pg_catalog', false],
    ['postgres', 'Shop', 'shop', false],
    ['postgres', 'shop', 'a'.repeat(64), false],
    ['mysql', 'shop', 'shop', true],
    ['mysql', 'root', 'shop', false],
    ['mysql', 'shop', 'mysql', false],
    ['mysql', "shop'@'%", 'shop', false],
    ['mysql', 'shop', 'shop`', false],
    ['mysql', 'a'.repeat(33), 'shop', false],
    ['dragonfly', 'default', 'shop', false],
    ['dragonfly', 'shop app', 'shop', false],
  ])('%s user %p database %p accepted: %p', (service, user, database, accepted) => {
    const definition = { postgres, mysql, dragonfly }[service as 'postgres'];
    const names = service === 'dragonfly' ? [user] : [user, database];
    expect(names.every((name) => definition.namePattern.test(name))).toBe(accepted);
  });

  test.each([
    ["it's", false],
    ['abc\\def-ghijklmnop', false],
    ['short', false],
    ['a'.repeat(129), false],
    ['A-b_c'.repeat(4), true],
  ])('password %p accepted: %p', (password, accepted) => {
    if (accepted) expect(passwordLiteral(password)).toBe(`'${password}'`);
    else expect(() => passwordLiteral(password)).toThrow();
  });

  // Bug caught: a provision that checks its names only after it has connected, or not at all.
  test('a bad name is refused before any connection', async () => {
    const unreachable: AdminTarget = { ...admin(), host: '127.0.0.1', port: 9 };
    await expect(postgres.provision(unreachable, grant('shop"', 'shop'))).rejects.toThrow(
      'Postgres cannot use the name "shop""',
    );
    await expect(mysql.provision(unreachable, grant('shop', 'x`y'))).rejects.toThrow(
      'MySQL cannot use the name "x`y"',
    );
  });
});
