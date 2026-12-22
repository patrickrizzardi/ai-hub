import { describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import type { Socket } from 'bun';
import { createHash, createHmac } from 'node:crypto';
import { serverConfig, withAdmin } from '../database/admin';
import { generatePassword, passwordLiteral } from '../modules/services/definition';
import { isAdminRefusedCause, plainCause } from '../modules/services/errors';
import type { AdminTarget, ProjectGrant } from '../modules/services/definition';
import { dragonfly } from '../modules/services/definitions/dragonfly';
import {
  capsReadTime,
  grantedName,
  mysql,
  namesCollide,
  schemasToDrop,
} from '../modules/services/definitions/mysql';
import {
  postgres,
  postgresChoicesForTests,
  scramVerifier,
} from '../modules/services/definitions/postgres';
import { beginAttempt, reversalOf } from '../modules/services/madeByAttempt';
import { scratchName } from './template-database';

/*
 * A project's user and databases on a service (definitions/*.ts provision). High tier: what one
 * project's agent can reach, what another project's can, and what reaches the server's log.
 * Postgres runs against the real compose Postgres the suite uses (its admin, a scratch-named role
 * and databases the suite's sweep drops later, template-database.ts); MySQL and Dragonfly
 * provisioning runs for real in scripts/services-smoke.ts, against services-host, which the suite
 * does not start, so MySQL's rules are tested here as the pure functions its provision and drop
 * call. The name and password checks below run before any statement, for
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

// A TCP address in front of the compose Postgres that closes every connection at once until
// `opensAfterMs` has passed (a published port whose server is not up behind it yet), then passes
// them through; with null it never opens. One listener holds the port throughout, so no other
// process can take it between the gate's creation and its opening.
const gateTo = async (
  target: { host: string; port: number },
  opensAfterMs: number | null,
): Promise<{ port: number; stop: () => void }> => {
  interface Link {
    upstream: Socket | null;
    queued: Array<Uint8Array>;
  }
  let passing = false;
  const listener = Bun.listen<Link | null>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open: async (client) => {
        if (!passing) {
          client.end();
          return;
        }
        client.data = { upstream: null, queued: [] };
        const link = client.data;
        link.upstream = await Bun.connect({
          hostname: target.host,
          port: target.port,
          socket: {
            data: (_upstream, chunk) => {
              client.write(chunk);
            },
            close: () => {
              client.end();
            },
          },
        });
        for (const chunk of link.queued) link.upstream.write(chunk);
      },
      data: (client, chunk) => {
        const link = client.data;
        if (link === null || link === undefined) return;
        if (link.upstream === null) link.queued.push(chunk);
        else link.upstream.write(chunk);
      },
      close: (client) => {
        client.data?.upstream?.end();
      },
    },
  });
  const timer =
    opensAfterMs === null
      ? null
      : setTimeout(() => {
          passing = true;
        }, opensAfterMs);
  return {
    port: listener.port,
    stop: () => {
      if (timer !== null) clearTimeout(timer);
      listener.stop(true);
    },
  };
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

  // High tier (concurrent session launches of one project). Bug caught: sessions launching together
  // each provision their own copy as the same user; the role's CREATE and ALTER raced and failed with
  // "tuple concurrently updated" or a unique violation on pg_authid_rolname_index, so the launch
  // reported that the server would not make the session's copies (10 of 12 failed before the lock).
  test('provisions of one user side by side all succeed', async () => {
    const user = scratchName();
    const password = generatePassword();
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, async (_, copy) =>
        postgres.provision(admin(), { user, password, databases: [`${user}_s${copy}`] }),
      ),
    );
    expect(
      results.map((result) => (result.status === 'fulfilled' ? 'made' : String(result.reason))),
    ).toEqual(Array.from({ length: 12 }, () => 'made'));
    expect(await loginWorks({ user, password, databases: [] }, `${user}_s11`)).toBe(true);
  });

  // High tier (a launch right after the instance reports healthy). Bug caught: the first admin
  // connection of a launch made while the published address still reaches nothing (the health check
  // runs inside the container) failing at once, "Failed to connect", and the launch with it.
  test('a server that accepts connections only after the first tries is waited for', async () => {
    const gate = await gateTo(admin(), 800);
    try {
      const user = scratchName();
      const report = await postgres.provision(
        { ...admin(), host: '127.0.0.1', port: gate.port },
        { user, password: generatePassword(), databases: [user] },
      );
      expect(report).toEqual({ userCreated: true, databasesCreated: [user] });
    } finally {
      gate.stop();
    }
  });

  // High tier (the wait is bounded and says why). Bug caught: a wait that never ends, or ends with
  // an error that does not name the refusal and the time waited.
  test('a server that never accepts connections fails after the wait, naming the cause and time', async () => {
    const gate = await gateTo(admin(), null);
    try {
      const error = await postgres
        .provision(
          { ...admin(), host: '127.0.0.1', port: gate.port, connectWaitMs: 1000 },
          { user: scratchName(), password: generatePassword(), databases: [] },
        )
        .then(
          () => null,
          (thrown: unknown) => thrown as Error,
        );
      expect(error?.message).toMatch(
        /^Postgres did not accept connections for 1\.\d s: Connection closed before the connection was established$/,
      );
      expect(plainCause(error)).toBe('the hub lost its connection to the server');
    } finally {
      gate.stop();
    }
  });

  // High tier. Bug caught: a refused admin sign-in worded as a plain refusal, which the cure text
  // then answers with a retry. Each server words it its own way.
  test.each([
    ["MySQL: Access denied for user 'root'@'10.0.0.2' (using password: YES)"],
    ['Dragonfly: WRONGPASS invalid username-password pair or user is disabled.'],
    ['Postgres: password authentication failed for user "postgres"'],
  ])('%s is worded as the admin sign-in being refused', (text) => {
    expect(isAdminRefusedCause(`${plainCause(new Error(text))}.`)).toBe(true);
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
    const grant: ProjectGrant = { user, password: generatePassword(), databases: [] };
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

// Runs `work` as `user` connected to `database` on the compose Postgres.
const asUser = async <T>(
  user: { user: string; password: string },
  database: string,
  work: (sql: SQL) => Promise<T>,
): Promise<T> => {
  const { host, port } = admin();
  const sql = new SQL({
    adapter: 'postgres',
    hostname: host,
    port,
    username: user.user,
    password: user.password,
    database,
    max: 1,
    connectionTimeout: 5,
  });
  try {
    return await work(sql);
  } finally {
    await sql.close();
  }
};

describe('Postgres: a role per database', () => {
  // High tier (authz between databases). Bug caught: a database's role that can connect to a
  // sibling database of its attachment, or to another attachment's database on the server (CONNECT
  // left to PUBLIC, or one role owning both); a role made a superuser, or able to create roles,
  // replicate or bypass row security (an admin of the engine); CREATEDB dropped, which the hub keeps
  // so a test suite can make its scratch databases.
  test('each role reaches its own database and no other, and is no admin', async () => {
    const grants: Array<ProjectGrant> = [0, 1, 2].map(() => {
      const user = scratchName();
      return { user, password: generatePassword(), databases: [user] };
    });
    await Promise.all(grants.map(async (grant) => postgres.provision(admin(), grant)));
    const [own, sibling, other] = grants as [ProjectGrant, ProjectGrant, ProjectGrant];
    const reached = await Promise.all([
      loginWorks(own, own.user),
      loginWorks(own, sibling.user),
      loginWorks(own, other.user),
      loginWorks(sibling, sibling.user),
      loginWorks(sibling, own.user),
    ]);
    expect(reached).toEqual([true, false, false, true, false]);
    const rights = await withAdmin(async (client) =>
      client.query(
        `SELECT rolsuper, rolcreaterole, rolreplication, rolbypassrls, rolcreatedb
           FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
        [[own.user, sibling.user]],
      ),
    );
    expect(rights.rows).toEqual(
      [0, 1].map(() => ({
        rolsuper: false,
        rolcreaterole: false,
        rolreplication: false,
        rolbypassrls: false,
        rolcreatedb: true,
      })),
    );
  });

  const ownersOf = async (names: Array<string>): Promise<Record<string, string>> => {
    const owners = await withAdmin(async (client) =>
      client.query<{ datname: string; owner: string }>(
        `SELECT d.datname, r.rolname AS owner FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
          WHERE d.datname = ANY($1)`,
        [names],
      ),
    );
    return Object.fromEntries(owners.rows.map((row) => [row.datname, row.owner]));
  };

  const keptOwner = async (
    grant: ProjectGrant,
    database: string,
  ): Promise<Array<{ owner: string }>> =>
    asUser(grant, database, async (sql) => {
      await sql`INSERT INTO kept VALUES (1)`;
      const rows: Array<{ owner: string }> =
        await sql`SELECT tableowner AS owner FROM pg_tables WHERE tablename = 'kept'`;
      return [...rows];
    });

  // High tier (a migrated database's data). Bug caught: a database that once shared the
  // attachment's role not moved to its own role with every object in it (its new role signs in and
  // cannot read its own table), the move also handing over an unrelated database of the old role
  // (REASSIGN OWNED reaches every database a role owns), or a second provision that fails or moves
  // anything back.
  test('provision moves a database another role holds, and its tables, to its own role', async () => {
    const old: ProjectGrant = {
      user: scratchName(),
      password: generatePassword(),
      databases: [],
    };
    const database = old.user;
    const unrelated = scratchName();
    await postgres.provision(admin(), { ...old, databases: [database, unrelated] });
    await asUser(old, database, async (sql) => sql`CREATE TABLE kept (n int)`);
    const own: ProjectGrant = {
      user: scratchName(),
      password: generatePassword(),
      databases: [database],
    };
    await postgres.provision(admin(), own);
    expect(await postgres.provision(admin(), own)).toEqual({
      userCreated: false,
      databasesCreated: [],
    });
    expect(await ownersOf([database, unrelated])).toEqual({
      [database]: own.user,
      [unrelated]: old.user,
    });
    expect(await keptOwner(own, database)).toEqual([{ owner: own.user }]);
  });

  // High tier (convergence after a partial failure). A move that stopped partway, under the earlier
  // cluster-wide REASSIGN, could leave a database owned by its sibling's role. Bug caught: a
  // provision that decides from what the old role still owns (nothing, here) and so leaves the
  // first database with the wrong role, unreachable by its own; a retry that moves the sibling's
  // own database too.
  test('provision brings a database a sibling role was left holding back to its own role', async () => {
    const first: ProjectGrant = {
      user: scratchName(),
      password: generatePassword(),
      databases: [],
    };
    const sibling: ProjectGrant = { ...first, user: scratchName(), password: generatePassword() };
    const database = first.user;
    await postgres.provision(admin(), { ...sibling, databases: [sibling.user, database] });
    await asUser(sibling, database, async (sql) => sql`CREATE TABLE kept (n int)`);
    await postgres.provision(admin(), { ...first, databases: [database] });
    expect(await ownersOf([database, sibling.user])).toEqual({
      [database]: first.user,
      [sibling.user]: sibling.user,
    });
    expect([await keptOwner(first, database), await loginWorks(sibling, database)]).toEqual([
      [{ owner: first.user }],
      false,
    ]);
  });
});

describe("Postgres's drop of some of an attachment's databases", () => {
  /*
   * High tier (data loss). What dropDatabases chooses, read from the real catalog (pg_database and
   * the owning roles) with its own SQL; the DROP DATABASE it then runs on each is
   * scripts/services-smoke-remove.ts's, since one waits for a checkpoint, longer than a test may
   * take. Each case makes a scratch role and the databases it names, `<prefix>_<suffix>`, made by
   * the role unless listed as the admin's. Bug caught, one per row: a database the attachment keeps
   * taken for a scratch database of the removed one because its name extends it (`shop_test`
   * beside `shop`), with its own scratch database; a database the admin made taken for the role's
   * scratch, or a named one the server lacks answered as dropped; the scratch databases of a
   * removed `shop_test` left behind because `shop` stays.
   */
  test.each<
    [
      string,
      { role: Array<string>; admin: Array<string> },
      { databases: Array<string>; keep: Array<string> },
      Array<string>,
    ]
  >([
    [
      'a kept name that extends it',
      { role: ['shop', 'shop_test', 'shop_t1'], admin: [] },
      { databases: ['shop'], keep: ['shop_test'] },
      ['shop', 'shop_t1'],
    ],
    [
      "the admin's database",
      { role: ['x', 'x_t1'], admin: ['x_admin'] },
      { databases: ['x', 'x_gone'], keep: [] },
      ['x', 'x_t1'],
    ],
    [
      'a removed name that extends a kept one',
      { role: ['shop', 'shop_test', 'shop_test_t1'], admin: [] },
      { databases: ['shop_test'], keep: ['shop'] },
      ['shop_test', 'shop_test_t1'],
    ],
  ])('%s', async (_case, made, grant, dropped) => {
    const prefix = scratchName();
    const role = scratchName();
    const name = (suffix: string): string => `${prefix}_${suffix}`;
    await withAdmin(async (client) => client.query(`CREATE ROLE "${role}"`));
    // side by side, one connection each: one after another runs near a test's second under load
    await Promise.all(
      [
        ...made.role.map((suffix) => `CREATE DATABASE "${name(suffix)}" OWNER "${role}"`),
        ...made.admin.map((suffix) => `CREATE DATABASE "${name(suffix)}"`),
      ].map(async (statement) => withAdmin(async (client) => client.query(statement))),
    );
    const chosen = await postgresChoicesForTests.drop(admin(), {
      user: role,
      databases: grant.databases.map(name),
      keep: grant.keep.map(name),
    });
    expect(chosen.map((full) => full.slice(prefix.length + 1)).sort()).toEqual(dropped);
  });
});

describe("Postgres's record of what a failed attempt made", () => {
  /*
   * High tier (data loss: madeByAttempt.ts over the real catalog). The record is read with the
   * definition's own snapshot SQL before and after a stand-in for the attempt's provision, and the
   * revert's choice read with its own SQL (the DROP itself is the smoke's, scripts/
   * services-smoke-remove.ts). Bug caught, one per row: an edit that names the agent's existing
   * `analytics` taking it back with its scratch database `analytics_t1` when the edit fails (the
   * answer would say nothing was lost); a revert that takes a named database the role does not
   * own; an attach on an instance a crash left taking the earlier attempt's databases under other
   * names (`old`) with the role, which existed before it.
   */
  test.each<
    [
      string,
      { before: Array<string>; admin: Array<string>; made: Array<string> },
      { asked: Array<string>; dropsUser: boolean },
      { databases: Array<string>; dropUser: boolean },
    ]
  >([
    [
      "an edit naming the agent's analytics",
      { before: ['analytics', 'analytics_t1', 'app'], admin: [], made: ['fresh'] },
      { asked: ['analytics', 'fresh'], dropsUser: false },
      { databases: ['fresh'], dropUser: false },
    ],
    [
      'a named database the admin made during the attempt',
      { before: [], admin: ['admins'], made: ['fresh'] },
      { asked: ['admins', 'fresh'], dropsUser: false },
      { databases: ['fresh'], dropUser: false },
    ],
    [
      'an attach over a role a crash left',
      { before: ['old', 'old_t1'], admin: [], made: ['new'] },
      { asked: ['new'], dropsUser: true },
      { databases: ['new'], dropUser: false },
    ],
  ])('%s', async (_case, made, scope, taken) => {
    const prefix = scratchName();
    const role = scratchName();
    const name = (suffix: string): string => `${prefix}_${suffix}`;
    const create = async (suffixes: Array<string>, owner: string | null): Promise<void> => {
      await Promise.all(
        suffixes.map(async (suffix) =>
          withAdmin(async (client) =>
            client.query(
              `CREATE DATABASE "${name(suffix)}"${owner === null ? '' : ` OWNER "${owner}"`}`,
            ),
          ),
        ),
      );
    };
    await withAdmin(async (client) => client.query(`CREATE ROLE "${role}"`));
    await create(made.before, role);
    const at = { user: role, databases: scope.asked.map(name), dropsUser: scope.dropsUser };
    const attempt = await beginAttempt(postgres, admin(), at);
    await Promise.all([create(made.made, role), create(made.admin, null)]);
    const { change } = await attempt.compare();
    const reversal = reversalOf(at, change);
    const chosen = await postgresChoicesForTests.revert(admin(), reversal);
    expect({
      databases: chosen.map((full) => full.slice(prefix.length + 1)).sort(),
      dropUser: reversal.dropUser,
    }).toEqual(taken);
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
  });
});

describe("MySQL's names, grants and drops", () => {
  // High tier (one database user's grant reaching a sibling database of its attachment). Bug
  // caught: two names of one attachment where one equals, extends or is extended by the other with
  // `_` let through, so one's user's scratch grant `<name>\_%` covers the other's database; or a
  // name that merely shares a start refused.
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

  // High tier (data loss; definition.ts databasesToDrop, which every definition's drop decides
  // with). Bug caught: a drop that takes a database its own scratch pattern does not cover (`_`
  // read as any character, so `shopX1` for `shop`), or a system schema; one that leaves its own
  // database or a scratch one behind; one that takes a database the attachment keeps because its
  // name extends the removed one (`shop_test` beside `shop`), or keeps the scratch databases of a
  // removed name that extends a kept one (`shop_test_2` once `shop_test` goes and `shop` stays).
  test.each<[ReadonlyArray<string>, ReadonlyArray<string>, ReadonlyArray<string>]>([
    [['shop'], [], ['shop', 'shop_1', 'shop_test', 'shop_test_2']],
    [['information'], [], []],
    [['shop'], ['shop_test'], ['shop', 'shop_1']],
    [['shop_test'], ['shop'], ['shop_test', 'shop_test_2']],
    [['shop'], ['shop'], []],
  ])('drops %p, keeps %p -> drops %p', (databases, keep, dropped) => {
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
    expect(schemasToDrop({ databases, keep }, existing)).toEqual([...dropped]);
  });

  // High tier (a grant reaching a database made later under a removed name). Bug caught: a revoke
  // that reads a grant's name wrong, so a session copy's own grant or its scratch pattern
  // (`shop\_s0123\_%`) outlives its name's removal, or a wildcard grant no hub statement writes is
  // taken for a name.
  test.each([
    ['shop', 'shop'],
    ['shop\\_%', 'shop'],
    ['shop\\_s0123456789ab', 'shop_s0123456789ab'],
    ['shop\\_s0123456789ab\\_%', 'shop_s0123456789ab'],
    ['shop_x', null],
    ['%', null],
    ['shop\\%', null],
  ])('a grant on %p is on %p', (db, name) => {
    expect(grantedName(db)).toBe(name);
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
