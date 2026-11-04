import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { createHash, createHmac } from 'node:crypto';
import { serverConfig, withAdmin } from '../database/admin';
import { generatePassword, passwordLiteral } from '../modules/services/definition';
import type { AdminTarget, ProjectGrant } from '../modules/services/definition';
import { dragonfly } from '../modules/services/definitions/dragonfly';
import {
  capsReadTime,
  databasesToDrop,
  mysql,
  namesCollide,
} from '../modules/services/definitions/mysql';
import { postgres, scramVerifier } from '../modules/services/definitions/postgres';
import { scratchName } from './template-database';

/*
 * A project's user and databases on a service (definitions/*.ts provision). High tier: what one
 * project's agent can reach, what another project's can, and what reaches the server's log.
 * Postgres runs against the real compose Postgres the suite uses (its admin, a scratch-named role
 * and databases the suite's sweep drops later, template-database.ts); MySQL and Dragonfly
 * provisioning runs for real in scripts/services-smoke.ts, against services-host, which the suite
 * does not start, so MySQL's rules for a shared server are tested here as the pure functions its
 * provision and deprovision call. The name and password checks below run before any statement, for
 * all three. That a wiped volume comes back with the hook-provisioned user is shown through the
 * lifecycle, in services-instances.test.ts.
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
    const grant: ProjectGrant = {
      user,
      password: generatePassword(),
      databases: [user],
      reserved: [],
    };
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
    const first: ProjectGrant = { user, password: generatePassword(), databases: [], reserved: [] };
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

  // High tier (the sweep's and the leftover check's SQL). Bug caught: a listing that answers no
  // databases, or not the ones the server holds, so the sweep never finds an ended session's copy
  // and the leftover check passes anything. (The drop is proven by scripts/services-smoke.ts: a
  // DROP DATABASE waits for a checkpoint, which under the suite's parallel load runs past a test's
  // second.)
  test('lists the databases the server holds', async () => {
    const user = scratchName();
    const grant: ProjectGrant = {
      user,
      password: generatePassword(),
      databases: [user],
      reserved: [],
    };
    await postgres.provision(admin(), grant);
    const listed = await postgres.listDatabases(admin());
    expect([
      listed.includes(user),
      listed.includes('postgres'),
      listed.includes(`${user}_x`),
    ]).toEqual([true, true, false]);
  });

  // High tier (a secret reaching a log). Bug caught: the project's password sent to the server as
  // a plain literal, which the server writes into its log with any statement that fails, and the
  // hub copies the log's last lines into the row, the push and the error body; the stored verifier
  // shows that what the server got was a verifier, and the login above that it is a working one.
  test('the server is sent a SCRAM verifier, never the password', async () => {
    const user = scratchName();
    const grant: ProjectGrant = { user, password: generatePassword(), databases: [], reserved: [] };
    await postgres.provision(admin(), grant);
    const stored = await withAdmin(async (client) =>
      client.query<{ rolpassword: string }>(
        'SELECT rolpassword FROM pg_authid WHERE rolname = $1',
        [user],
      ),
    );
    expect(stored.rows[0]?.rolpassword).toMatch(
      /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/,
    );
    expect(await loginWorks(grant, 'postgres')).toBe(true);
  });
});

describe('the SCRAM-SHA-256 verifier', () => {
  // High tier (an authentication derivation). Bug caught: a StoredKey or ServerKey derived wrong
  // (the HMAC keys swapped, the hash left out, the iterations or salt misplaced), which the server
  // would store and then refuse every login with. Checked against RFC 7677's exchange: the
  // client's proof must recover the StoredKey, and the ServerKey must sign as the server did.
  test("RFC 7677's user and password", () => {
    const verifier = scramVerifier('pencil', {
      salt: Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64'),
      iterations: 4096,
    });
    const [, iterationsAndSalt = '', keys = ''] = verifier.split('$');
    expect(iterationsAndSalt).toBe('4096:W22ZaJ0SNY7soEsUEjb6gQ==');
    const [storedKey = Buffer.alloc(0), serverKey = Buffer.alloc(0)] = keys
      .split(':')
      .map((key) => Buffer.from(key, 'base64'));
    const nonce = 'rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0';
    const authMessage = `n=user,r=rOprNGfwEbeRWgbNEkqO,r=${nonce},s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,c=biws,r=${nonce}`;
    const serverSignature = createHmac('sha256', serverKey).update(authMessage).digest('base64');
    expect(serverSignature).toBe('6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=');
    const clientSignature = createHmac('sha256', storedKey).update(authMessage).digest();
    const proof = Buffer.from('dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=', 'base64');
    const clientKey = Buffer.from(proof.map((byte, i) => byte ^ (clientSignature[i] ?? 0)));
    expect(createHash('sha256').update(clientKey).digest().equals(storedKey)).toBe(true);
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
    reserved: [],
  });
  test.each([
    ['postgres', 'shop', 'shop', true],
    ['postgres', 'shop"; DROP ROLE x; --', 'shop', false],
    ['postgres', 'postgres', 'shop', false],
    ['postgres', 'shop', 'pg_catalog', false],
    ['postgres', 'Shop', 'shop', false],
    ['postgres', 'shop', 'a'.repeat(64), false],
    ['postgres', 'shop', 'template0', false],
    ['postgres', 'shop', 'template1', false],
    ['postgres', 'public', 'shop', false],
    ['postgres', 'none', 'shop', false],
    ['postgres', 'current_user', 'shop', false],
    ['postgres', 'session_user', 'shop', false],
    ['postgres', 'current_role', 'shop', false],
    ['postgres', 'publicity', 'template10', true],
    ['mysql', 'shop', 'shop', true],
    ['mysql', 'root', 'shop', false],
    ['mysql', 'shop', 'mysql', false],
    ['mysql', "shop'@'%", 'shop', false],
    ['mysql', 'shop', 'shop`', false],
    ['mysql', 'a'.repeat(33), 'shop', false],
    ['mysql', 'shop', 'information', false],
    ['mysql', 'shop', 'performance', false],
    ['mysql', 'shop', 'sys', false],
    ['mysql', 'shop', 'information_schema', false],
    ['mysql', 'shop', 'performance_schema', false],
    ['mysql', 'shop', 'informational', true],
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
    await expect(
      mysql.provision(unreachable, { ...grant('p_12', 'shop'), reserved: ['shop_test'] }),
    ).rejects.toThrow(
      'MySQL database "shop" overlaps "shop_test", which another project uses on this server',
    );
  });
});

describe("MySQL's names on a shared server", () => {
  // High tier (one project's grants and drops reaching another's databases). Bug caught: a name
  // that equals, extends or is extended by another project's with `_` let through, so one's
  // scratch grant `<name>\_%` covers the other's; or a name that merely shares a start refused.
  test.each([
    ['shop', 'shop', true],
    ['shop', 'shop_test', true],
    ['shop_test', 'shop', true],
    ['shop', 'shop_a_b', true],
    ['shop', 'shopping', false],
    ['shop_', 'shop', true],
    ['shop', 'shoq_test', false],
    ['shop_a', 'shop_b', false],
    ['a', 'b', false],
  ])('%p and %p collide: %p', (a, b, collide) => {
    expect(namesCollide(a, b)).toBe(collide);
  });

  // High tier (a version parser). Bug caught: a 5.7 server older than 5.7.8 (an allowed version is a
  // free-form tag) having every admin connection refused on the unknown max_execution_time, or a
  // server that has it running the admin's reads with no time limit of their own.
  test.each([
    ['5.7.7', false],
    ['5.7.8', true],
    ['5.7.44-log', true],
    ['5.6.51', false],
    ['8.0.0', true],
    ['9.7.0', true],
    ['not a version', false],
  ])('MySQL %p caps a read: %p', (version, caps) => {
    expect(capsReadTime(version)).toBe(caps);
  });

  // High tier (data loss). Bug caught: a deprovision that drops another project's database because
  // it matches this one's scratch pattern, a database its own scratch pattern does not cover (`_`
  // read as any character, so `shopX1` for `shop`), or a system schema; or one that leaves its own
  // database or a scratch one behind.
  test.each<[ReadonlyArray<string>, ReadonlyArray<string>, ReadonlyArray<string>]>([
    [['shop'], [], ['shop', 'shop_1', 'shop_test', 'shop_test_2']],
    [['shop'], ['shop_test'], ['shop', 'shop_1']],
    [['shop_test'], ['shop'], []],
    [['shop', 'blog'], ['blog_x'], ['shop', 'shop_1', 'shop_test', 'shop_test_2', 'blog']],
    [['information'], [], []],
  ])('own %p, reserved %p -> drops %p', (own, reserved, dropped) => {
    const existing = [
      'shop',
      'shop_1',
      'shop_test',
      'shop_test_2',
      'shopX1',
      'shopping',
      'blog',
      'blog_x',
      'mysql',
      'sys',
      'information_schema',
      'performance_schema',
    ];
    expect(databasesToDrop(own, existing, reserved)).toEqual([...dropped]);
  });

  // High tier. Bug caught: the URL a project's environment carries for MySQL 8 and later without
  // TLS, so its client's first login under caching_sha2_password fails; or one that asks for TLS
  // from 5.7, which works without it.
  test.each([
    ['9.7', 'mysql://p_12:pw@h:20001/shop?sslmode=require'],
    ['8.4', 'mysql://p_12:pw@h:20001/shop?sslmode=require'],
    ['5.7', 'mysql://p_12:pw@h:20001/shop'],
  ])('MySQL %s exposes %p', (version, url) => {
    expect(
      mysql.exposedValues(
        { host: 'h', port: 20_001, version },
        { user: 'p_12', password: 'pw', database: 'shop' },
      ).url,
    ).toBe(url);
  });
});
