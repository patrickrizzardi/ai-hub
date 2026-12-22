import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import type { Attachments } from '../modules/services/attachments';
import { createDaemon } from '../modules/services/daemon';
import type { Instances } from '../modules/services/instances';
import type { RuntimeEnvs } from '../modules/services/runtimeEnv';
import { createFakeServers, granteesOn, ownedBy } from './fakeServiceServers';
import type { FakeServer, FakeServers } from './fakeServiceServers';
import { daemonTime, startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Service attachments (modules/services/attachments.ts, attachmentPlan.ts, attachmentEdit.ts,
 * runtimeEnv.ts, settings.ts's guards) against a real scratch database, the real daemon client over
 * a fake Engine API (fakeDaemon.ts), and the service definitions with their servers faked at the
 * wire (fakeServiceServers.ts). High tier throughout: these decide which user a project's agents
 * log in as, which databases a removal drops, and where a generated password can end up.
 */

let db: ScratchDatabase;
let fake: FakeDaemon;
let m: {
  attachments: typeof import('../modules/services/attachments');
  instances: typeof import('../modules/services/instances');
  runtime: typeof import('../modules/services/runtimeEnv');
  settings: typeof import('../modules/services/settings');
  serviceSecrets: typeof import('../modules/secrets/serviceSecrets');
  store: typeof import('../modules/secrets/store');
  rowUpdated: typeof import('../modules/library/rowUpdated');
  Attachment: typeof import('../database/models/ServiceAttachment').default;
  Instance: typeof import('../database/models/ServiceInstance').default;
  Secret: typeof import('../database/models/Secret').default;
  Setting: typeof import('../database/models/ServiceSetting').default;
};
let user = 0;
let shop = 0;
let blog = 0;
let otherUser = 0;
let otherProject = 0;

interface World {
  servers: FakeServers;
  instances: Instances;
  attachments: Attachments;
  runtime: RuntimeEnvs;
}
const made: Array<Instances> = [];

const world = (startTimeoutMs = 500): World => {
  const servers = createFakeServers();
  const instances = m.instances.createInstances({
    daemon: createDaemon(fake.socket),
    registry: servers.registry,
    host: 'services-host',
    pollMs: 1,
    startTimeoutMs,
    reconcileRetryMs: [],
  });
  made.push(instances);
  const attachments = m.attachments.createAttachments({ instances, registry: servers.registry });
  return { servers, instances, attachments, runtime: m.runtime.createRuntimeEnv(attachments) };
};

const codeOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) =>
      (error as { code?: string }).code ?? (error instanceof Error ? error.message : String(error)),
  );

// The databases a fake server holds, its own system ones left out.
const projectDatabases = (server: FakeServer): Array<string> =>
  [...server.databases].filter((name) => name !== 'mysql' && name !== 'sys').sort();

const errorOf = async (work: Promise<unknown>): Promise<Error> =>
  work.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as Error,
  );

// The generated password of an attachment, as only the services module reads it.
const passwordOf = async (attachmentId: number): Promise<string> => {
  const row = await m.Attachment.findByPk(attachmentId);
  if (row === null) throw new Error('no attachment');
  const found = await m.serviceSecrets.openServiceSecrets(row.userId, [row.secretId]);
  return found.get(row.secretId) ?? '';
};

// The admin password the instance's container was made with, as the fake daemon holds it.
const adminPasswordOf = async (w: World, instanceId: number): Promise<string> =>
  (await w.instances.adminTarget(instanceId)).password;

// Postgres's variables renamed, for a project that attaches it beside MySQL.
const POSTGRES_BESIDE = {
  host: 'PG_HOST',
  port: 'PG_PORT',
  user: 'PG_USER',
  password: 'PG_PASSWORD',
  database: 'PG_DATABASE',
  url: 'PG_URL',
  adminUser: 'PG_ADMIN_USER',
  adminPassword: 'PG_ADMIN_PASSWORD',
};

beforeAll(async () => {
  db = await startScratchDatabase();
  fake = await startFakeDaemon();
  const { default: User } = await import('../database/models/User');
  const { default: Project } = await import('../database/models/Project');
  user = (await User.create({ email: 'attach@test.local', password: 'unused', name: 'a' })).id;
  const project = async (name: string): Promise<number> =>
    (
      await Project.create({
        userId: user,
        name,
        githubUrl: null,
        workspacePath: `/workspaces/${crypto.randomUUID()}`,
      })
    ).id;
  shop = await project('Shop');
  blog = await project('Blog');
  otherUser = (await User.create({ email: 'other@test.local', password: 'unused', name: 'b' })).id;
  otherProject = (
    await Project.create({
      userId: otherUser,
      name: 'Private Launch',
      githubUrl: null,
      workspacePath: `/workspaces/${crypto.randomUUID()}`,
    })
  ).id;
  m = {
    attachments: await import('../modules/services/attachments'),
    instances: await import('../modules/services/instances'),
    runtime: await import('../modules/services/runtimeEnv'),
    settings: await import('../modules/services/settings'),
    serviceSecrets: await import('../modules/secrets/serviceSecrets'),
    store: await import('../modules/secrets/store'),
    rowUpdated: await import('../modules/library/rowUpdated'),
    Attachment: (await import('../database/models/ServiceAttachment')).default,
    Instance: (await import('../database/models/ServiceInstance')).default,
    Secret: (await import('../database/models/Secret')).default,
    Setting: (await import('../database/models/ServiceSetting')).default,
  };
});

beforeEach(async () => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(`DELETE FROM "serviceAttachments"; DELETE FROM "secrets";
    DELETE FROM "serviceInstances"; DELETE FROM "serviceSettings"`);
  for (const service of ['postgres', 'mysql', 'dragonfly']) {
    await m.settings.updateServiceSettings(service, { enabled: true }, { callerId: user });
  }
  fake.containers.clear();
  fake.volumes.clear();
});

afterEach(() => {
  for (const instances of made.splice(0)) instances.close();
});

afterAll(async () => {
  await fake.stop();
  await db.stop();
});

describe('attaching', () => {
  // High tier (all or nothing). Bug caught: an attach that writes rows before the service made the
  // user (a project whose variables point at nothing), or one whose provision failed but that
  // leaves an attachment, a sealed password, the instance it made, or the user on the server; a
  // failure that answers with the generated password in its text or its server's detail, or that
  // gives the server's raw line where the owner reads the cause.
  test('makes the user, databases and variables, and a failed provision leaves nothing', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'postgres' });
    expect([view.user, view.databases, view.env.map(({ envName }) => envName)]).toEqual([
      `hub_p${shop}`,
      ['shop'],
      [
        'DB_HOST',
        'DB_PORT',
        'DB_USER',
        'DB_PASSWORD',
        'DB_NAME',
        'DATABASE_URL',
        'DB_ADMIN_USER',
        'DB_ADMIN_PASSWORD',
      ],
    ]);
    const server = w.servers.at(view.instance.port);
    expect([server.users.get(`hub_p${shop}`), server.databases.has('shop')]).toEqual([
      await passwordOf(view.id),
      true,
    ]);
    w.servers.failNext.message = 'ERROR: CREATE USER ... IDENTIFIED BY $PASSWORD was refused';
    const failed = await errorOf(
      w.attachments.attach(user, shop, {
        service: 'mysql',
        env: {
          host: 'MY_HOST',
          port: 'MY_PORT',
          user: 'MY_USER',
          password: 'MY_PASSWORD',
          database: 'MY_DB',
          url: 'MY_URL',
          adminUser: 'MY_ADMIN_USER',
          adminPassword: 'MY_ADMIN_PASSWORD',
        },
      }),
    );
    expect([(failed as { code?: string }).code, failed.message]).toEqual([
      'provisionFailed',
      "MySQL 9.7 would not make the project's users or databases: the server refused the statement. Nothing was attached.",
    ]);
    expect((failed as { detail?: string }).detail).toContain('[secret: MySQL 9.7 password]');
    expect([
      await m.Attachment.count({ where: { service: 'mysql' } }),
      await m.Secret.count({ where: { kind: 'service' } }),
      await m.Instance.count({ where: { service: 'mysql' } }),
      [...fake.containers.keys()].filter((name) => name.includes('mysql')),
    ]).toEqual([0, 1, 0, []]);
  });

  // High tier (all or nothing). Bug caught: an attach whose rows fail after the provision succeeded
  // (a typed secret took one of its variable names meanwhile) leaving its instance, its container or
  // a row behind.
  test('a failed attach whose rows fail leaves no instance behind', async () => {
    const w = world();
    // a typed secret takes one of the variable names between the provision and the rows
    w.servers.afterProvision.run = async () => {
      await m.store.createSecret(user, {
        kind: 'project',
        projectId: shop,
        envName: 'DB_HOST',
        name: 'Taken meanwhile',
        value: 'typed-value-123',
      });
    };
    const code = await codeOf(
      w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] }),
    );
    expect([
      code,
      await m.Attachment.count(),
      await m.Instance.count(),
      [...fake.containers.keys()],
    ]).toEqual(['envNameSecret', 0, 0, []]);
  });

  // What the refusal cases attach against: shop on MySQL, a typed secret DB_PASSWORD on blog, and
  // Dragonfly switched off.
  const refusalWorld = async (): Promise<World> => {
    const w = world();
    await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['shop'],
      env: {
        host: 'MY_HOST',
        port: 'MY_PORT',
        user: 'MY_USER',
        password: 'MY_PASSWORD',
        database: 'MY_DB',
        url: 'MY_URL',
        adminUser: 'MY_ADMIN_USER',
        adminPassword: 'MY_ADMIN_PASSWORD',
      },
    });
    await m.store.createSecret(user, {
      kind: 'project',
      projectId: blog,
      envName: 'DB_PASSWORD',
      name: 'Database password',
      value: 'typed-value-123',
    });
    await m.settings.updateServiceSettings('dragonfly', { enabled: false }, { callerId: user });
    return w;
  };

  // High tier (the refusals the AttachErrors board shows, each with its own code). Bug caught: an
  // attach accepted on a switched-off service or a version not allowed, twice for one project, with
  // a name the service refuses (or whose session copy it would, at each service's length limit),
  // two names of its own that overlap, with a variable a typed secret or another attachment has, or
  // with a reserved one.
  test.each([
    ['switched off', 'blog', { service: 'dragonfly' }, 'serviceDisabled'],
    ['version not allowed', 'blog', { service: 'postgres', version: '17' }, 'versionNotAllowed'],
    ['twice', 'shop', { service: 'mysql' }, 'alreadyAttached'],
    ['bad name', 'blog', { service: 'postgres', databases: ['Bad-Name'] }, 'databaseNameInvalid'],
    [
      'system schema',
      'blog',
      { service: 'mysql', databases: ['performance'] },
      'databaseNameInvalid',
    ],
    [
      'too long for a MySQL session',
      'blog',
      { service: 'mysql', databases: ['a'.repeat(19)], scope: 'session' },
      'databaseNameInvalid',
    ],
    [
      'too long for a Postgres session',
      'blog',
      { service: 'postgres', databases: ['a'.repeat(50)], scope: 'session' },
      'databaseNameInvalid',
    ],
    [
      'two of its own that overlap',
      'blog',
      { service: 'mysql', databases: ['blog', 'blog_test'], env: { password: 'X_PW' } },
      'databaseNamesOverlap',
    ],
    ['typed secret', 'blog', { service: 'postgres' }, 'envNameSecret'],
    [
      'another attachment',
      'shop',
      { service: 'postgres', env: { host: 'MY_HOST' } },
      'envNameAttachment',
    ],
    [
      'reserved',
      'blog',
      { service: 'postgres', env: { url: 'HTTPS_PROXY', password: 'PG_PW' } },
      'envNameReserved',
    ],
    [
      'given twice',
      'blog',
      { service: 'postgres', env: { url: 'PG_X', host: 'PG_X', password: 'PG_PW' } },
      'envNameInvalid',
    ],
  ] as const)('refuses an attach: %s', async (_name, which, input, code) => {
    const w = await refusalWorld();
    const project = which === 'shop' ? shop : blog;
    expect(await codeOf(w.attachments.attach(user, project, input))).toBe(code);
    expect(await m.Attachment.count()).toBe(1);
  });

  // High tier (where a refusal shows, and the other direction). Bug caught: a refusal under no field
  // for the dialog, or with a message that does not say whose name it is; a typed secret allowed a
  // service variable's name.
  test('names the field, and guards the typed secrets too', async () => {
    const w = await refusalWorld();
    const typed = await errorOf(w.attachments.attach(user, blog, { service: 'postgres' }));
    expect((typed as { issues?: Array<{ path: string }> }).issues?.map(({ path }) => path)).toEqual(
      ['env.password'],
    );
    expect(typed.message).toBe(
      'DB_PASSWORD is already a Blog secret, "Database password". Rename this one, or delete that secret first.',
    );
    expect(
      await codeOf(
        m.store.createSecret(user, {
          kind: 'project',
          projectId: shop,
          envName: 'MY_HOST',
          name: 'x',
          value: 'v-1234567',
        }),
      ),
    ).toContain('MY_HOST is a variable of this project');
    expect(await m.Attachment.count()).toBe(1);
  });

  // High tier (user naming). Bug caught: a user named from a database name, so two projects with the
  // same database name on their own instances, or one project across restarts, share or change users.
  test('names the user from the project, the same across restarts', async () => {
    const w = world();
    const one = await w.attachments.attach(user, shop, { service: 'postgres', databases: ['app'] });
    const two = await w.attachments.attach(user, blog, { service: 'postgres', databases: ['app'] });
    expect([one.user, two.user]).toEqual([`hub_p${shop}`, `hub_p${blog}`]);
    const password = await passwordOf(one.id);
    w.servers.wipe(one.instance.port);
    await w.instances.stop(one.instance.id).done;
    await w.instances.ensureRunning(one.instance.id);
    expect(w.servers.at(one.instance.port).users.get(`hub_p${shop}`)).toBe(password);
  });
});

describe('the start hook', () => {
  // High tier (re-provisioning). Bug caught: a wiped volume coming back with no user or databases,
  // a Dragonfly restart the hub did not make leaving the project's ACL user gone (it lives in memory
  // only), a hook failure whose stored reason or log line holds a project's password, or a failed
  // attachment the next launch does not try again.
  test('makes users and databases again after a wipe and a restart, and scrubs its errors', async () => {
    const w = world();
    const pg = await w.attachments.attach(user, shop, { service: 'postgres' });
    await w.instances.wipe(pg.instance.id).done;
    w.servers.wipe(pg.instance.port);
    await w.instances.ensureRunning(pg.instance.id);
    expect(w.servers.at(pg.instance.port).databases.has('shop')).toBe(true);
    const df = await w.attachments.attach(user, shop, { service: 'dragonfly' });
    const container = [...fake.containers.values()].find(({ name }) => name.includes('dragonfly'));
    if (container === undefined) throw new Error('no dragonfly container');
    // each restart a minute after the last, so two never share a start time (the hook would not
    // run again)
    let restarts = 0;
    const restart = (): void => {
      restarts += 1;
      w.servers.wipe(df.instance.port);
      container.startedAt = daemonTime(new Date(Date.now() + restarts * 60_000));
    };
    restart();
    await w.instances.ensureRunning(df.instance.id);
    expect(w.servers.at(df.instance.port).users.has(`hub_p${shop}`)).toBe(true);
    const password = await passwordOf(df.id);
    const logged: Array<string> = [];
    const spies = (['error', 'warn', 'log'] as const).map((level) =>
      spyOn(console, level).mockImplementation((...args: Array<unknown>) => {
        logged.push(
          args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '),
        );
      }),
    );
    try {
      restart();
      w.servers.failNext.message = 'ACL SETUSER hub_p1 on >$PASSWORD: refused';
      // the instance runs; the attachment that could not be made carries why
      expect((await w.instances.ensureRunning(df.instance.id)).state).toBe('running');
      const failure = (await m.Attachment.findByPk(df.id))?.failure ?? '';
      for (const text of [failure, ...logged]) expect(text).not.toContain(password);
      // the row holds the plain cause alone; the server's own line, scrubbed, is only in the log
      expect(failure).toBe('the server refused the statement.');
      expect(logged.join('\n')).toContain('[secret: Dragonfly password]');
      // the next launch tries it again, and it is made
      const env = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
      env.release();
      expect([
        (await m.Attachment.findByPk(df.id))?.failure,
        w.servers.at(df.instance.port).users.has(`hub_p${shop}`),
      ]).toEqual([null, true]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('a broken attachment', () => {
  // High tier (a broken attachment must not stop its instance). Bug caught: the start hook failing
  // the instance's start when the attachment's password will not open, or its user the service
  // keeps refusing, so the owner cannot start it to look at it; the broken project's launch not
  // refused, or its refusal not telling the owner what removing the attachment deletes; the
  // attachment not removable.
  test.each([
    ['its password will not open', 'password'],
    ['the service keeps refusing its user', 'refused'],
  ] as const)(
    'starts its instance when %s, refuses its launch, and detaches',
    async (_name, how) => {
      const w = world();
      const view = await w.attachments.attach(user, shop, {
        service: 'mysql',
        databases: ['shop'],
      });
      if (how === 'password') {
        const row = await m.Attachment.findByPk(view.id);
        await m.Secret.update(
          { ciphertext: Buffer.from('not a sealed value') },
          { where: { id: row?.secretId ?? 0 } },
        );
      } else {
        w.servers.failFor.add(`hub_p${shop}`);
      }
      const quiet = spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await w.instances.stop(view.instance.id).done;
        w.servers.wipe(view.instance.port);
        expect((await w.instances.ensureRunning(view.instance.id)).state).toBe('running');
        const broken = await errorOf(
          w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null }),
        );
        expect([
          (broken as { code?: string }).code,
          broken.message.startsWith(
            'The MySQL 9.7 attachment is not usable, and making it again for this session failed: ',
          ),
          broken.message.includes(
            "removing an attachment removes the project's whole MySQL instance, its container and data volume",
          ),
          (await m.Attachment.findByPk(view.id))?.failure === null,
          w.instances.leaseHolders(view.instance.id),
        ]).toEqual(['attachmentBroken', true, true, false, []]);
        const gone = await w.attachments.detach(user, view.id);
        expect([gone.user, await m.Attachment.count({ where: { id: view.id } })]).toEqual([
          `hub_p${shop}`,
          0,
        ]);
      } finally {
        quiet.mockRestore();
      }
    },
  );

  // High tier (a broken attachment must not stop its instance). Bug caught: a database error while
  // the start hook records the attachment's failure escaping the hook, so the instance's start
  // fails.
  test('starts its instance when recording a broken attachment fails', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    w.servers.failFor.add(`hub_p${shop}`);
    const quiet = spyOn(console, 'error').mockImplementation(() => undefined);
    const { refuseUpdates } = await import('./refuseWrites');
    const allowWrites = await refuseUpdates({
      name: `refuseFailureOf${view.id}`,
      table: 'serviceAttachments',
      when: `OLD."id" = ${view.id} AND NEW."failure" IS DISTINCT FROM OLD."failure"`,
      message: 'connection lost',
    });
    try {
      await w.instances.stop(view.instance.id).done;
      expect((await w.instances.ensureRunning(view.instance.id)).state).toBe('running');
    } finally {
      await allowWrites();
      quiet.mockRestore();
    }
    expect((await m.Attachment.findByPk(view.id))?.failure).toBeNull();
  });
});

describe("a crash's orphan on the project's own instance", () => {
  // High tier (a crash between the provision and the rows). Bug caught: the project's own user left
  // on its instance with no rows, and its next attach not bringing that user's password up to date
  // (a user whose password nobody holds).
  test("a project's own orphan is taken back by its next attach", async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    const { sequelize } = await import('../database/models');
    await sequelize.query(`DELETE FROM "serviceAttachments"; DELETE FROM "secrets"`);
    const server = w.servers.at(view.instance.port);
    expect([server.users.has(`hub_p${shop}`), server.databases.has('shop')]).toEqual([true, true]);
    const again = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    expect([again.instance.id, server.users.get(`hub_p${shop}`)]).toEqual([
      view.instance.id,
      await passwordOf(again.id),
    ]);
  });

  // A crash between shop's attach of `shop` and its rows, with a scratch database its agent made:
  // the user and both databases stay on the server, granted to shop's user alone, with no rows.
  const crashedShop = async (w: World): Promise<FakeServer> => {
    const view = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    const server = w.servers.at(view.instance.port);
    server.databases.add('shop_t1');
    const { sequelize } = await import('../database/models');
    await sequelize.query(`DELETE FROM "serviceAttachments"; DELETE FROM "secrets"`);
    return server;
  };

  // High tier (data loss). Bug caught: an attach that takes back the project's own orphan and then
  // fails to write its rows dropping that orphan's databases (the project's data an earlier crash
  // left) with what it made itself, or the user granted them, so the data is gone or no longer the
  // project's to use.
  test('a failed re-attach keeps the orphan it took back, and drops only what it made', async () => {
    const w = world();
    const server = await crashedShop(w);
    w.servers.afterProvision.run = async () => {
      await m.store.createSecret(user, {
        kind: 'project',
        projectId: shop,
        envName: 'DB_HOST',
        name: 'Typed',
        value: 'typed-value-123',
      });
    };
    const refused = await codeOf(
      w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop', 'store'] }),
    );
    expect([
      refused,
      ['shop', 'shop_t1', 'store'].map((name) => server.databases.has(name)),
      granteesOn(server, 'shop_t1'),
      server.users.has(`hub_p${shop}`),
    ]).toEqual(['envNameSecret', [true, true, false], [`hub_p${shop}`], true]);
  });

  // A typed secret takes DB_HOST between the provision and the rows, so the attach's rows fail.
  const rowsFailNext = (w: World): void => {
    w.servers.afterProvision.run = async () => {
      await m.store.createSecret(user, {
        kind: 'project',
        projectId: shop,
        envName: 'DB_HOST',
        name: 'Typed',
        value: 'typed-value-123',
      });
    };
  };

  /*
   * High tier (data loss through an undo). The orphan holds `shop_test_x` (attached under that name,
   * then crashed) and the re-attach asks for `shop_test`, which takes it back as one of its scratch
   * databases; then the rows fail. Bug caught: the undo dropping `shop_test_x` with the `shop_test`
   * it made (the scratch rule), or leaving it with no grant (an undo that revokes more than it
   * added strands it).
   */
  test("a failed re-attach of a name the orphan extends keeps the orphan's data and grant", async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['shop_test_x'],
    });
    const server = w.servers.at(view.instance.port);
    const { sequelize } = await import('../database/models');
    await sequelize.query(`DELETE FROM "serviceAttachments"; DELETE FROM "secrets"`);
    rowsFailNext(w);
    const refused = await codeOf(
      w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop_test'] }),
    );
    expect([
      refused,
      server.databases.has('shop_test_x'),
      server.databases.has('shop_test'),
      granteesOn(server, 'shop_test_x'),
      // DB_HOST is the typed secret's now
      await codeOf(
        w.attachments.attach(user, shop, {
          service: 'mysql',
          databases: ['shop_test'],
          env: { host: 'SHOP_HOST' },
        }),
      ),
    ]).toEqual(['envNameSecret', true, false, [`hub_p${shop}`], null]);
  });

  /*
   * High tier (data loss). A per-project Postgres a crash left with no attachment (a failed attach
   * whose removal of the instance failed), holding the earlier attempt's databases under other
   * names, made by the project's role. A new attach whose rows fail must take back what it made and
   * nothing else. Bug caught: the undo dropping every database the role owns, with the role.
   */
  test('a failed attach on an instance a crash left keeps what was there', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'postgres',
      databases: ['before'],
    });
    const server = w.servers.at(view.instance.port);
    ownedBy(server, view.user, 'before_t1');
    const { sequelize } = await import('../database/models');
    await sequelize.query(`DELETE FROM "serviceAttachments"; DELETE FROM "secrets"`);
    rowsFailNext(w);
    const refused = await codeOf(
      w.attachments.attach(user, shop, { service: 'postgres', databases: ['fresh'] }),
    );
    expect([refused, projectDatabases(server), server.users.has(view.user)]).toEqual([
      'envNameSecret',
      ['before', 'before_t1'],
      true,
    ]);
  });
});

describe('detaching', () => {
  // High tier (what a removal drops). Bug caught: a removal while a session of the project holds
  // the instance; a MySQL attachment's instance (its container and data) left behind with no
  // attachment; a sealed password left with no attachment.
  test('waits for the sessions, then removes the instance with its data', async () => {
    const w = world();
    const mine = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    await w.attachments.attach(user, shop, { service: 'postgres', env: POSTGRES_BESIDE });
    const lease = w.instances.acquireLease(
      mine.instance.id,
      m.attachments.holderOf(shop, `session:${crypto.randomUUID()}`),
    );
    const held = await errorOf(w.attachments.detach(user, mine.id));
    expect([(held as { code?: string }).code, held.message]).toEqual([
      'attachmentInUse',
      '1 session is using it: an untitled session. Remove it when it ends.',
    ]);
    lease.release();
    const dropped = await w.attachments.detach(user, mine.id);
    expect([
      dropped.databases,
      dropped.user,
      await m.Instance.count({ where: { id: mine.instance.id } }),
      [...fake.containers.keys()].filter((name) => name.includes('mysql')),
      [...fake.volumes].filter((name) => name.includes('mysql')),
      await m.Secret.count({ where: { kind: 'service' } }),
      await m.Attachment.count(),
    ]).toEqual([['shop'], `hub_p${shop}`, 0, [], [], 1, 1]);
  });
});

describe("a project's removal", () => {
  // High tier (all or nothing; nothing leaks). Bug caught: a project delete that drops one
  // attachment and is then refused by a session holding the other (half its data gone, the project
  // kept), or one that leaves a per-project instance nothing attaches (a crash between its row and
  // the attachment's), whose container and volume leak when the project's row goes and whose port is
  // handed out again.
  test('is refused whole while a session holds one attachment, and removes an unattached instance', async () => {
    const w = world();
    const my = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    const df = await w.attachments.attach(user, shop, { service: 'dragonfly' });
    const lease = w.instances.acquireLease(
      df.instance.id,
      m.attachments.holderOf(shop, `session:${crypto.randomUUID()}`),
    );
    expect(await codeOf(w.attachments.removeProjectAttachments(shop))).toBe('attachmentInUse');
    expect([
      await m.Attachment.count({ where: { projectId: shop } }),
      w.servers.at(my.instance.port).databases.has('shop'),
    ]).toEqual([2, true]);
    lease.release();
    const stray = await w.instances.findOrCreate({
      service: 'postgres',
      version: '18',
      projectId: shop,
    });
    await w.instances.ensureRunning(stray.id);
    await w.attachments.removeProjectAttachments(shop);
    expect([
      await m.Attachment.count({ where: { projectId: shop } }),
      await m.Instance.count({ where: { projectId: shop } }),
      [...fake.containers.keys()],
    ]).toEqual([0, 0, []]);
  });
});

describe('editing an attachment', () => {
  // High tier (the refusals of PATCH /service-attachments/:id, each with its code). Bug caught: an
  // edit that gives a variable a reserved name (the agent's proxy), a typed secret's or another
  // attachment's name, removes a default the attachment needs, or adds a database that overlaps its
  // own.
  test.each([
    ['a reserved name', { rename: 'HTTPS_PROXY' }, 'envNameReserved'],
    ["a typed secret's name", { rename: 'TYPED_X' }, 'envNameSecret'],
    ["another attachment's name", { rename: 'REDIS_URL' }, 'envNameAttachment'],
    ['a removed default', { removeDefault: true }, 'entryFixed'],
    ['an overlap with its own', { addDatabases: ['shop_test'] }, 'databaseNamesOverlap'],
  ] as const)('refuses %s', async (_name, change, code) => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['shop'],
      env: {
        host: 'S_HOST',
        port: 'S_PORT',
        user: 'S_USER',
        password: 'S_PW',
        database: 'S_DB',
        url: 'S_URL',
        adminUser: 'S_ADMIN_USER',
        adminPassword: 'S_ADMIN_PASSWORD',
      },
    });
    await w.attachments.attach(user, shop, { service: 'dragonfly' });
    await m.store.createSecret(user, {
      kind: 'project',
      projectId: shop,
      envName: 'TYPED_X',
      name: 'Typed',
      value: 'typed-value-123',
    });
    const host = view.env.find(({ carries }) => carries === 'host')?.id ?? 0;
    const patch =
      'rename' in change
        ? { rename: [{ id: host, envName: change.rename }] }
        : 'removeDefault' in change
          ? { remove: [host] }
          : { addDatabases: [...change.addDatabases] };
    const before = await w.attachments.list(user, shop);
    expect(await codeOf(w.attachments.update(user, view.id, patch))).toBe(code);
    expect(await w.attachments.list(user, shop)).toEqual(before);
  });
});

// Holds the daemon's answer to the first request whose path matches, until `release`; `reached`
// resolves once the request is in. Ordering by the daemon's own state, never by a clock.
const holdDaemon = (path: RegExp): { reached: Promise<void>; release: () => void } => {
  const gate = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  fake.behaviour.hold = { path, until: gate.promise, reached: reached.resolve };
  return { reached: reached.promise, release: gate.resolve };
};

const CONTAINER_START = /^\/containers\/[^/]+\/start$/;
const CONTAINER_REMOVAL = /^\/containers\/(?!create$)[^/]+$/;

// Resolves the first time an instance is looked up for an allocation (instances.ts allocate), which
// is what an attach does the moment it reaches findOrCreate.
const allocationSeen = (): Promise<void> => {
  const seen = Promise.withResolvers<void>();
  const original = m.Instance.findOne.bind(m.Instance);
  spyOn(m.Instance, 'findOne').mockImplementation((async (options?: { transaction?: unknown }) => {
    const found = await original(options as never);
    if (options?.transaction !== undefined) seen.resolve();
    return found;
  }) as never);
  return seen.promise;
};

const untilTrue = async (check: () => Promise<boolean>): Promise<void> => {
  while (!(await check())) await Bun.sleep(2);
};

// What another operation on the project does while a start is held: it runs, or it stalls.
const otherProjectOperation = async (
  w: World,
  projectId: number,
  release: () => void,
): Promise<string> => {
  const ran = w.attachments.ctx.withProject(projectId, async () => 'ran');
  const stalled = Bun.sleep(300).then(() => 'stalled');
  const outcome = await Promise.race([ran, stalled]);
  release();
  await ran;
  return outcome;
};

describe('an instance that is found, started or removed while attaches and edits run', () => {
  afterEach(() => {
    fake.behaviour.hold = null;
    spyOn(m.Instance, 'findOne').mockRestore();
  });

  // High tier (data integrity: a user's attach). Bug caught: a failed attach removing its instance
  // (remove checked the leases once, before it stopped the container) after another attach of the
  // same project and version had found that instance and before it held its lease, so the second
  // attach failed on an instance that was gone, or ran on one with no container.
  test('a failed attach cannot remove an instance a concurrent attach of the same version just found', async () => {
    const w = world(20_000);
    const removal = holdDaemon(CONTAINER_REMOVAL);
    w.servers.failNext.message = 'ERROR: CREATE USER ... was refused';
    const failing = errorOf(w.attachments.attach(user, shop, { service: 'postgres' }));
    await removal.reached;
    const found = allocationSeen();
    const concurrent = w.attachments.attach(user, shop, { service: 'postgres' });
    await found;
    removal.release();
    expect(((await failing) as { code?: string }).code).toBe('provisionFailed');
    const view = await concurrent;
    expect([
      await m.Attachment.count(),
      await m.Instance.count(),
      (await w.instances.find(view.instance.id)).state,
    ]).toEqual([1, 1, 'running']);
  });

  // High tier (the project's lock is every launch's door). Bug caught: an edit that adds a database
  // to an attachment whose instance is stopped starting it under the project's lock, so every other
  // operation on the project (a turn's launch) waits out a cold start of up to a minute and a pull.
  test('an edit starts a stopped instance without holding the project lock', async () => {
    const w = world(20_000);
    const view = await w.attachments.attach(user, shop, { service: 'postgres' });
    await w.instances.stop(view.instance.id).done;
    const start = holdDaemon(CONTAINER_START);
    const editing = w.attachments.update(user, view.id, { addDatabases: ['shop_two'] });
    await start.reached;
    const outcome = await otherProjectOperation(w, shop, start.release);
    const edited = await editing;
    expect([outcome, edited.databases]).toEqual(['ran', ['shop', 'shop_two']]);
  });

  // High tier (same bug, the attach's path). Bug caught: an attach whose instance stopped between
  // its first start and its turn at the project's lock starting it again under that lock.
  test('an attach whose instance stopped while it waited for the lock starts it outside the lock', async () => {
    const w = world(20_000);
    const unlock = Promise.withResolvers<void>();
    const holding = w.attachments.ctx.withProject(blog, async () => unlock.promise);
    const attaching = w.attachments.attach(user, blog, { service: 'postgres' });
    const instanceRow = async (): Promise<{ id: number; state: string } | null> =>
      m.Instance.findOne({ where: { projectId: blog } });
    await untilTrue(async () => (await instanceRow())?.state === 'running');
    await w.instances.stop((await instanceRow())?.id ?? 0).done;
    const start = holdDaemon(CONTAINER_START);
    unlock.resolve();
    await holding;
    await start.reached;
    const outcome = await otherProjectOperation(w, blog, start.release);
    const view = await attaching;
    expect([outcome, (await w.instances.find(view.instance.id)).state]).toEqual(['ran', 'running']);
  });
});

describe('the settings guards', () => {
  // High tier (settings integrity). Bug caught: a service switched off, or a version taken off the
  // list, while a project attaches it, so its next start is refused and its agents run without
  // their database; a cleared list whose defaults drop an attached version slipping through.
  test('keep a service on and its versions allowed while attached', async () => {
    const w = world();
    await m.settings.updateServiceSettings(
      'mysql',
      { allowedVersions: ['9.7', '8.4'] },
      { callerId: user },
    );
    await w.attachments.attach(user, shop, { service: 'mysql', version: '8.4' });
    const off = await errorOf(
      m.settings.updateServiceSettings('mysql', { enabled: false }, { callerId: user }),
    );
    const removed = await errorOf(
      m.settings.updateServiceSettings('mysql', { allowedVersions: ['9.7'] }, { callerId: user }),
    );
    const cleared = await errorOf(
      m.settings.updateServiceSettings('mysql', { allowedVersions: null }, { callerId: user }),
    );
    expect(
      [off, removed, cleared].map((error) => [(error as { code?: string }).code, error.message]),
    ).toEqual([
      [
        'serviceInUse',
        "MySQL cannot be switched off while Shop attaches it. Remove those attachments first; removing an attachment removes the project's whole MySQL instance, its container and data volume, including any database the attachment does not list.",
      ],
      [
        'versionInUse',
        "MySQL 8.4 cannot leave the allowed versions while Shop uses it. Remove those attachments first; removing an attachment removes the project's whole MySQL instance, its container and data volume, including any database the attachment does not list.",
      ],
      [
        'versionInUse',
        "MySQL 8.4 cannot leave the allowed versions while Shop uses it. Remove those attachments first; removing an attachment removes the project's whole MySQL instance, its container and data volume, including any database the attachment does not list.",
      ],
    ]);
    expect((await m.settings.findServiceSettings('mysql')).allowedVersions.value).toEqual([
      '9.7',
      '8.4',
    ]);
    await m.settings.updateServiceSettings(
      'mysql',
      { allowedVersions: ['8.4', '9.7', '8.0'] },
      { callerId: user },
    );
  });

  // High tier (cross-account exposure). Bug caught: a refusal naming another account's projects, so
  // one account learns what another builds by trying to switch a service off.
  test("never name another account's project", async () => {
    const w = world();
    await m.settings.updateServiceSettings(
      'mysql',
      { allowedVersions: ['9.7', '8.4'] },
      { callerId: user },
    );
    await w.attachments.attach(otherUser, otherProject, { service: 'mysql', version: '8.4' });
    const onlyOthers = await errorOf(
      m.settings.updateServiceSettings('mysql', { enabled: false }, { callerId: user }),
    );
    await w.attachments.attach(user, shop, { service: 'mysql', version: '8.4' });
    const mixed = await errorOf(
      m.settings.updateServiceSettings('mysql', { enabled: false }, { callerId: user }),
    );
    const version = await errorOf(
      m.settings.updateServiceSettings('mysql', { allowedVersions: ['9.7'] }, { callerId: user }),
    );
    const messages = [onlyOthers, mixed, version].map((error) => error.message);
    expect(messages.join('\n')).not.toContain('Private Launch');
    expect(messages.map((message) => message.slice(0, message.indexOf('. Remove')))).toEqual([
      'MySQL cannot be switched off while 1 project of another account attaches it',
      'MySQL cannot be switched off while Shop and 1 project of another account attach it',
      'MySQL 8.4 cannot leave the allowed versions while Shop and 1 project of another account use it',
    ]);
    expect(messages[1]).toContain('you can remove only your own');
  });
});

describe('the password', () => {
  // High tier (credential exposure). Bug caught: the generated password in an attach's answer, a
  // list, a preview, a variables list, an edit, a push to any client, or a log line.
  test('is in no answer, push or log line', async () => {
    const w = world();
    const seen: Array<unknown> = [];
    m.rowUpdated.setRowUpdatePublisher((_user, message) => seen.push(message));
    m.rowUpdated.setHubRowUpdatePublisher((message) => seen.push(message));
    const spies = (['error', 'warn', 'log', 'info'] as const).map((level) =>
      spyOn(console, level).mockImplementation((...args: Array<unknown>) => {
        seen.push(args.map(String).join(' '));
      }),
    );
    try {
      const view = await w.attachments.attach(user, shop, { service: 'postgres' });
      seen.push(view);
      seen.push(await w.attachments.list(user, shop));
      seen.push(await w.attachments.preview(user, shop, { service: 'mysql' }));
      seen.push(await w.attachments.serviceVariables(user, shop));
      seen.push(
        await w.attachments.update(user, view.id, {
          add: [{ envName: 'TEST_DATABASE_URL', carries: 'url', label: 'Test database' }],
        }),
      );
      const env = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
      env.release();
      const password = await passwordOf(view.id);
      expect(env.env['DB_PASSWORD']).toBe(password);
      expect(JSON.stringify(seen)).not.toContain(password);
      expect(JSON.stringify(seen)).toContain('postgres://hub_p');
    } finally {
      for (const spy of spies) spy.mockRestore();
      m.rowUpdated.setRowUpdatePublisher(() => undefined);
      m.rowUpdated.setHubRowUpdatePublisher(() => undefined);
    }
  });
});

describe('projectRuntimeEnv', () => {
  // High tier (what an agent connects to). Bug caught: a sandbox given the hub's address instead of
  // 127.0.0.1 and its route, a route to anything but the services host and an instance port, leases
  // left held after a refusal, one session's end releasing another's overlapping lease, a hub
  // process given the sandbox's address, a URL whose database or password is not the attachment's;
  // the admin variables missing, carrying another password than the instance's container was made
  // with, or left out of the redactor.
  test('resolves for the sandbox and for the hub, and refuses a route off the allow-list', async () => {
    const w = world();
    const pg = await w.attachments.attach(user, shop, { service: 'postgres' });
    const df = await w.attachments.attach(user, shop, { service: 'dragonfly' });
    const password = await passwordOf(pg.id);
    const sandbox = await w.runtime.projectRuntimeEnv(shop, {
      consumer: 'sandbox',
      sessionId: 's-1',
    });
    expect([
      w.instances.leaseHolders(pg.instance.id),
      w.instances.leaseHolders(df.instance.id),
    ]).toEqual([[`project:${shop}:session:s-1`], [`project:${shop}:session:s-1`]]);
    // a second session's launch overlapping the first: ending one leaves the other's lease
    const second = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: 's-2' });
    sandbox.release();
    expect(w.instances.leaseHolders(pg.instance.id)).toEqual([`project:${shop}:session:s-2`]);
    second.release();
    expect(w.instances.leaseHolders(pg.instance.id)).toEqual([]);
    const shown: Record<string, string | undefined> = {
      ...sandbox.env,
      REDIS_URL: sandbox.env['REDIS_URL']?.replace(/:[^:@]+@/, ':pw@'),
    };
    expect(shown).toEqual({
      DB_HOST: '127.0.0.1',
      DB_PORT: '5432',
      DB_USER: `hub_p${shop}`,
      DB_PASSWORD: password,
      DB_NAME: 'shop',
      DATABASE_URL: `postgres://hub_p${shop}:${password}@127.0.0.1:5432/shop`,
      DB_ADMIN_USER: 'postgres',
      DB_ADMIN_PASSWORD: await adminPasswordOf(w, pg.instance.id),
      REDIS_URL: `redis://hub_p${shop}:pw@127.0.0.1:6379`,
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: '6379',
      REDIS_ADMIN_USER: 'default',
      REDIS_ADMIN_PASSWORD: await adminPasswordOf(w, df.instance.id),
    });
    expect(sandbox.routes).toEqual([
      { sandboxPort: 5432, target: { host: 'services-host', port: pg.instance.port } },
      { sandboxPort: 6379, target: { host: 'services-host', port: df.instance.port } },
    ]);
    // each URL is scrubbed whole under its own name, each password under its variable's
    expect(sandbox.secretsForRedaction).toEqual([
      { label: 'DATABASE_URL', value: sandbox.env['DATABASE_URL'] ?? '' },
      { label: 'DB_PASSWORD', value: password },
      { label: 'DB_ADMIN_PASSWORD', value: sandbox.env['DB_ADMIN_PASSWORD'] ?? '' },
      { label: 'REDIS_URL', value: sandbox.env['REDIS_URL'] ?? '' },
      { label: 'Dragonfly 1.38.0 password', value: await passwordOf(df.id) },
      { label: 'REDIS_ADMIN_PASSWORD', value: sandbox.env['REDIS_ADMIN_PASSWORD'] ?? '' },
    ]);
    const hub = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
    hub.release();
    expect([hub.env['DB_HOST'], hub.env['DB_PORT'], hub.routes]).toEqual([
      'services-host',
      String(pg.instance.port),
      [],
    ]);
    await m.Instance.update({ port: 40_000 }, { where: { id: pg.instance.id } });
    const refused = await errorOf(
      w.runtime.projectRuntimeEnv(shop, { consumer: 'sandbox', sessionId: 's-1' }),
    );
    expect(refused.message).toContain('is not a services instance');
    expect(w.instances.leaseHolders(df.instance.id)).toEqual([]);
  });

  // High tier (session-scoped databases). Bug caught: two sessions of one project sharing a
  // database, one session getting a new database on each launch, or a launch with no session
  // getting the shared name; a session's copies kept once it is retired or moved to another project
  // (left on the server for good after a crash or a failed drop); a copy dropped while its session
  // is still the project's, or while it holds a lease (retired mid-run); a database that is not a
  // session copy, or another session's, dropped by the sweep.
  test("gives each session its own databases and drops a session's at the launch after it ends", async () => {
    const { default: Session } = await import('../database/models/Session');
    const { default: Account } = await import('../database/models/Account');
    const w = world();
    const view = await w.attachments.attach(user, blog, {
      service: 'mysql',
      databases: ['blog'],
      scope: 'session',
    });
    const accountId = (
      await Account.create({
        userId: user,
        name: 'Claude',
        isDefault: true,
        weeklyReset: new Date(),
      })
    ).id;
    const session = async (): Promise<string> => {
      const id = crypto.randomUUID();
      await Session.create({ id, accountId, userId: user, projectId: blog });
      return id;
    };
    const launch = async (sessionId: string | null): Promise<{ name: string; end: () => void }> => {
      const env = await w.runtime.projectRuntimeEnv(blog, { consumer: 'hub', sessionId });
      return { name: env.env['DB_NAME'] ?? '', end: env.release };
    };
    const ended = async (sessionId: string): Promise<string> => {
      const { name, end } = await launch(sessionId);
      end();
      return name;
    };
    const [s1, s2, s3, s4] = [await session(), await session(), await session(), await session()];
    const [one, again, two] = [await ended(s1), await ended(s1), await ended(s2)];
    const running = await launch(s3);
    expect(one).toMatch(/^blog_s[0-9a-f]{12}$/);
    expect([again, two === one]).toEqual([one, false]);
    const server = w.servers.at(view.instance.port);
    server.databases.add('blog_s_not_a_copy');
    expect([
      server.databases.has(one),
      server.databases.has(two),
      server.databases.has(running.name),
      server.databases.has('blog'),
    ]).toEqual([true, true, true, false]);
    // s1 retired, s2 moved to another project, s3 retired while its launch still holds the lease
    await Session.update({ retired: true }, { where: { id: [s1, s3] } });
    await Session.update({ projectId: shop }, { where: { id: s2 } });
    const four = await ended(s4);
    const left = (): Array<boolean> =>
      [one, two, running.name, four, 'blog_s_not_a_copy'].map((name) => server.databases.has(name));
    expect(left()).toEqual([false, false, true, true, true]);
    running.end();
    await ended(s4);
    expect(left()).toEqual([false, false, false, true, true]);
  });

  // Medium tier (a launch with no session: the owner's editor). Bug caught: one session-scoped
  // attachment failing the whole launch of a project (the editor did not start), or its variables
  // or a lease reaching a launch that has no session to make its copies for, or the project-scoped
  // attachments beside it being dropped with it.
  test('a launch with no session leaves out the session-scoped attachments and serves the rest', async () => {
    const w = world();
    const mysql = await w.attachments.attach(user, blog, {
      service: 'mysql',
      databases: ['blog'],
      scope: 'session',
    });
    const alone = await w.runtime.projectRuntimeEnv(blog, { consumer: 'sandbox', sessionId: null });
    expect([alone.env, alone.routes, alone.skipped]).toEqual([
      {},
      [],
      [{ id: mysql.id, service: 'mysql', version: mysql.version }],
    ]);
    expect(w.instances.leaseHolders(mysql.instance.id)).toEqual([]);
    alone.release();
    const df = await w.attachments.attach(user, blog, { service: 'dragonfly' });
    const both = await w.runtime.projectRuntimeEnv(blog, { consumer: 'sandbox', sessionId: null });
    expect(Object.keys(both.env).sort()).toEqual(
      ['REDIS_ADMIN_PASSWORD', 'REDIS_ADMIN_USER', 'REDIS_HOST', 'REDIS_PORT', 'REDIS_URL'].sort(),
    );
    expect(both.skipped.map(({ id }) => id)).toEqual([mysql.id]);
    expect(w.instances.leaseHolders(df.instance.id)).toEqual([`project:${blog}:sandbox`]);
    expect(w.instances.leaseHolders(mysql.instance.id)).toEqual([]);
    both.release();
    // a session still gets its own copy of the session-scoped attachment's database
    const withSession = await w.runtime.projectRuntimeEnv(blog, {
      consumer: 'sandbox',
      sessionId: 's-1',
    });
    expect(withSession.env['DB_NAME']).toMatch(/^blog_s[0-9a-f]{12}$/);
    expect(withSession.skipped).toEqual([]);
    withSession.release();
  });

  // High tier (leases). Bug caught: a turn's Stop while its launch waits for the project's lock (an
  // edit or a project's delete can hold it across a start of up to a minute and a
  // pull) not ending the wait, so the turn stays stuck until the lock is free; or the lock's work,
  // once it runs, taking the stopped launch's leases with nobody left to release them.
  test('an abort while another holds the project lock ends the wait and leaves no lease', async () => {
    const w = world();
    const pg = await w.attachments.attach(user, shop, { service: 'postgres' });
    let unlock = (): void => undefined;
    let locked = (): void => undefined;
    const inLock = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holding = w.attachments.ctx.withProject(shop, async () => {
      locked();
      await new Promise<void>((resolve) => {
        unlock = resolve;
      });
    });
    await inLock;
    const stop = new AbortController();
    const launch = w.runtime.projectRuntimeEnv(shop, {
      consumer: 'hub',
      sessionId: 's-1',
      signal: stop.signal,
    });
    stop.abort(new Error('The turn was stopped'));
    // settles while the lock is still held elsewhere
    const stopped = await errorOf(launch);
    unlock();
    await holding;
    // the stopped launch's queued work has run once this, queued behind it, does
    await w.attachments.ctx.withProject(shop, async () => Promise.resolve());
    expect([stopped.message, w.instances.leaseHolders(pg.instance.id)]).toEqual([
      'The turn was stopped',
      [],
    ]);
  });
});
