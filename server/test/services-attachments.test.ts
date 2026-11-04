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
import type { ServicesErrorCode } from '../../shared/validation/ServiceAttachment';
import type { Attachments } from '../modules/services/attachments';
import { createDaemon } from '../modules/services/daemon';
import type { Instances } from '../modules/services/instances';
import type { RuntimeEnvs } from '../modules/services/runtimeEnv';
import { createFakeServers } from './fakeServiceServers';
import type { FakeServers } from './fakeServiceServers';
import { daemonTime, startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Service attachments (modules/services/attachments.ts, attachmentPlan.ts, attachmentEdit.ts,
 * runtimeEnv.ts, settings.ts's guards) against a real scratch database, the real daemon client over
 * a fake Engine API (fakeDaemon.ts), and the service definitions with their servers faked at the
 * wire (fakeServiceServers.ts). High tier throughout: these decide which user a project's agents
 * log in as, which databases a removal drops, what a shared server hands to whom, and where a
 * generated password can end up.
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

interface World {
  servers: FakeServers;
  instances: Instances;
  attachments: Attachments;
  runtime: RuntimeEnvs;
}
const made: Array<Instances> = [];

const world = (): World => {
  const servers = createFakeServers();
  const instances = m.instances.createInstances({
    daemon: createDaemon(fake.socket),
    registry: servers.registry,
    host: 'services-host',
    pollMs: 1,
    startTimeoutMs: 500,
    reconcileRetryMs: [],
  });
  made.push(instances);
  const attachments = m.attachments.createAttachments({ instances, registry: servers.registry });
  return { servers, instances, attachments, runtime: m.runtime.createRuntimeEnv(attachments) };
};

const codeOf = async (work: Promise<unknown>): Promise<ServicesErrorCode | string | null> =>
  work.then(
    () => null,
    (error: unknown) =>
      (error as { code?: string }).code ?? (error instanceof Error ? error.message : String(error)),
  );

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
    await m.settings.updateServiceSettings(service, { enabled: true });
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
  // failure that answers with the generated password in its text.
  test('makes the user, databases and variables, and a failed provision leaves nothing', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'postgres' });
    expect([view.user, view.databases, view.env.map(({ envName }) => envName)]).toEqual([
      `hub_p${shop}`,
      ['shop'],
      ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'DATABASE_URL'],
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
        },
      }),
    );
    expect((failed as { code?: string }).code).toBe('provisionFailed');
    expect(failed.message).toContain('[secret: MySQL 9.7 password]');
    expect([
      await m.Attachment.count({ where: { service: 'mysql' } }),
      await m.Secret.count({ where: { kind: 'service' } }),
      await m.Instance.count({ where: { service: 'mysql' } }),
      [...fake.containers.keys()].filter((name) => name.includes('mysql')),
    ]).toEqual([0, 1, 0, []]);
  });

  // High tier (the refusals the AttachErrors board shows, each with its own code). Bug caught: an
  // attach accepted on a switched-off service or a version not allowed, twice for one project, with
  // a name the service refuses, with a name that overlaps another project's on the shared server
  // (its scratch grant would reach it), over a database a deleted project left (its data handed
  // over), with a variable a typed secret or another attachment has, or with a reserved one.
  test('refuses each name it cannot take, with its code', async () => {
    const w = world();
    const mysqlShop = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['shop'],
      env: {
        host: 'MY_HOST',
        port: 'MY_PORT',
        user: 'MY_USER',
        password: 'MY_PASSWORD',
        database: 'MY_DB',
        url: 'MY_URL',
      },
    });
    w.servers.at(mysqlShop.instance.port).databases.add('orphan');
    await m.store.createSecret(user, {
      kind: 'project',
      projectId: blog,
      envName: 'DB_PASSWORD',
      name: 'Database password',
      value: 'typed-value-123',
    });
    await m.settings.updateServiceSettings('dragonfly', { enabled: false });
    const cases: Array<[string, number, Record<string, unknown>, ServicesErrorCode]> = [
      ['switched off', blog, { service: 'dragonfly' }, 'serviceDisabled'],
      ['version not allowed', blog, { service: 'postgres', version: '17' }, 'versionNotAllowed'],
      ['twice', shop, { service: 'mysql' }, 'alreadyAttached'],
      ['bad name', blog, { service: 'postgres', databases: ['Bad-Name'] }, 'databaseNameInvalid'],
      [
        'system schema',
        blog,
        { service: 'mysql', databases: ['performance'] },
        'databaseNameInvalid',
      ],
      [
        'too long for a session',
        blog,
        { service: 'mysql', databases: ['a'.repeat(19)], scope: 'session' },
        'databaseNameInvalid',
      ],
      [
        'another project, equal',
        blog,
        { service: 'mysql', databases: ['shop'] },
        'databaseNameCollides',
      ],
      [
        'another project, extends',
        blog,
        { service: 'mysql', databases: ['shop_test'] },
        'databaseNameCollides',
      ],
      [
        'leftover',
        blog,
        { service: 'mysql', databases: ['orphan'], env: { password: 'X_PW' } },
        'databaseNameLeftover',
      ],
      [
        'reaches a leftover',
        blog,
        { service: 'mysql', databases: ['orphan_x'], env: { password: 'X_PW' } },
        'databaseNameLeftover',
      ],
      ['typed secret', blog, { service: 'postgres' }, 'envNameSecret'],
      [
        'another attachment',
        shop,
        { service: 'postgres', env: { host: 'MY_HOST' } },
        'envNameAttachment',
      ],
      [
        'reserved',
        blog,
        { service: 'postgres', env: { url: 'HTTPS_PROXY', password: 'PG_PW' } },
        'envNameReserved',
      ],
      [
        'given twice',
        blog,
        { service: 'postgres', env: { url: 'PG_X', host: 'PG_X', password: 'PG_PW' } },
        'envNameInvalid',
      ],
    ];
    const got: Array<[string, unknown]> = [];
    for (const [name, project, input] of cases) {
      got.push([name, await codeOf(w.attachments.attach(user, project, input))]);
    }
    expect(got).toEqual(cases.map(([name, , , code]) => [name, code]));
    // the field the dialog shows the refusal under
    const typed = await errorOf(w.attachments.attach(user, blog, { service: 'postgres' }));
    expect((typed as { issues?: Array<{ path: string }> }).issues?.map(({ path }) => path)).toEqual(
      ['env.password'],
    );
    expect(typed.message).toBe(
      'DB_PASSWORD is already a Blog secret, "Database password". Rename this one, or delete that secret first.',
    );
    // and the other way: a typed secret may not take a service variable's name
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
  // only), or a hook failure whose stored reason, push or thrown text holds a project's password.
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
    const restart = (): void => {
      w.servers.wipe(df.instance.port);
      container.startedAt = daemonTime(new Date(Date.now() + 60_000 * Math.random() + 1000));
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
      const failed = await errorOf(w.instances.ensureRunning(df.instance.id));
      const row = await m.Instance.findByPk(df.instance.id);
      for (const text of [failed.message, row?.failure ?? '', ...logged]) {
        expect(text).not.toContain(password);
      }
      expect(row?.failure).toContain('[secret: Dragonfly 1.38.0 password]');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('detaching', () => {
  // High tier (what a removal drops). Bug caught: a removal while a session of the project holds
  // the instance; one that drops another project's database or scratch database on the shared
  // server, or leaves its own; a per-project instance (and its data) left behind with no
  // attachment; a sealed password left with no attachment.
  test('waits for the sessions, drops only its own, and removes a per-project instance', async () => {
    const w = world();
    const mine = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    await w.attachments.attach(user, blog, { service: 'mysql', databases: ['blog'] });
    const server = w.servers.at(mine.instance.port);
    server.databases.add('shop_test');
    server.databases.add('blog_test');
    const lease = w.instances.acquireLease(
      mine.instance.id,
      m.attachments.holderOf(shop, `session:${crypto.randomUUID()}`),
    );
    const held = await errorOf(w.attachments.detach(user, mine.id));
    expect([(held as { code?: string }).code, held.message]).toEqual([
      'attachmentInUse',
      '1 session is using it: an untitled session. Remove it when it ends.',
    ]);
    // another project's session on the shared server does not hold this one
    const other = w.instances.acquireLease(
      mine.instance.id,
      m.attachments.holderOf(blog, 'session:x'),
    );
    lease.release();
    const dropped = await w.attachments.detach(user, mine.id);
    other.release();
    expect([dropped.databases, dropped.user, dropped.instanceRemoved]).toEqual([
      ['shop'],
      `hub_p${shop}`,
      false,
    ]);
    expect([...server.databases].sort()).toEqual(['blog', 'blog_test', 'mysql', 'sys']);
    expect([...server.users.keys()]).toEqual([`hub_p${blog}`]);
    const pg = await w.attachments.attach(user, shop, { service: 'postgres' });
    const gone = await w.attachments.detach(user, pg.id);
    expect(gone.instanceRemoved).toBe(true);
    expect([
      await m.Instance.count({ where: { id: pg.instance.id } }),
      [...fake.containers.keys()].filter((name) => name.includes('postgres')),
      await m.Secret.count({ where: { kind: 'service' } }),
      await m.Attachment.count(),
    ]).toEqual([0, [], 1, 1]);
  });
});

describe('the settings guards', () => {
  // High tier (settings integrity). Bug caught: a service switched off, or a version taken off the
  // list, while a project attaches it, so its next start is refused and its agents run without
  // their database; a cleared list whose defaults drop an attached version slipping through.
  test('keep a service on and its versions allowed while attached', async () => {
    const w = world();
    await m.settings.updateServiceSettings('mysql', { allowedVersions: ['9.7', '8.4'] });
    await w.attachments.attach(user, shop, { service: 'mysql', version: '8.4' });
    const off = await errorOf(m.settings.updateServiceSettings('mysql', { enabled: false }));
    const removed = await errorOf(
      m.settings.updateServiceSettings('mysql', { allowedVersions: ['9.7'] }),
    );
    const cleared = await errorOf(
      m.settings.updateServiceSettings('mysql', { allowedVersions: null }),
    );
    expect(
      [off, removed, cleared].map((error) => [(error as { code?: string }).code, error.message]),
    ).toEqual([
      [
        'serviceInUse',
        'MySQL cannot be switched off while Shop attaches it. Remove those attachments first.',
      ],
      [
        'versionInUse',
        'MySQL 8.4 cannot leave the allowed versions while Shop uses it. Remove those attachments first.',
      ],
      [
        'versionInUse',
        'MySQL 8.4 cannot leave the allowed versions while Shop uses it. Remove those attachments first.',
      ],
    ]);
    expect((await m.settings.findServiceSettings('mysql')).allowedVersions.value).toEqual([
      '9.7',
      '8.4',
    ]);
    await m.settings.updateServiceSettings('mysql', { allowedVersions: ['8.4', '9.7', '8.0'] });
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
  // left held after a refusal, a hub process given the sandbox's address, a URL whose database or
  // password is not the attachment's.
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
    sandbox.release();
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
      REDIS_URL: `redis://hub_p${shop}:pw@127.0.0.1:6379`,
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: '6379',
    });
    expect(sandbox.routes).toEqual([
      { sandboxPort: 5432, target: { host: 'services-host', port: pg.instance.port } },
      { sandboxPort: 6379, target: { host: 'services-host', port: df.instance.port } },
    ]);
    // each URL is scrubbed whole under its own name, each password under its variable's
    expect(sandbox.secretsForRedaction).toEqual([
      { label: 'DATABASE_URL', value: sandbox.env['DATABASE_URL'] ?? '' },
      { label: 'DB_PASSWORD', value: password },
      { label: 'REDIS_URL', value: sandbox.env['REDIS_URL'] ?? '' },
      { label: 'Dragonfly 1.38.0 password', value: expect.any(String) },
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
    expect(await codeOf(launch(null))).toContain('makes a database per session');
  });
});
