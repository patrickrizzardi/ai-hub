import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AttachmentView } from '../../shared/validation/ServiceAttachment';
import type { Attachments } from '../modules/services/attachments';
import { createDaemon } from '../modules/services/daemon';
import type { Instances } from '../modules/services/instances';
import { createFakeServers } from './fakeServiceServers';
import type { FakeServer, FakeServers } from './fakeServiceServers';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Removing one database from an attachment (PATCH /service-attachments/:id removeDatabases,
 * modules/services/attachmentEdit.ts) against a real scratch database, the real daemon client over
 * a fake Engine API and the definitions with their servers faked at the wire (fakeServiceServers.ts,
 * whose drop mirrors MySQL's scratch-aware one). High tier throughout: this drops a project's data,
 * on a server it may share with other projects. The real servers' drops are driven by
 * scripts/services-smoke.ts, and Postgres's role-owned scratch rule by services-provision.test.ts.
 */

let db: ScratchDatabase;
let fake: FakeDaemon;
let m: {
  attachments: typeof import('../modules/services/attachments');
  instances: typeof import('../modules/services/instances');
  settings: typeof import('../modules/services/settings');
  store: typeof import('../modules/secrets/store');
  Database: typeof import('../database/models/ServiceDatabase').default;
  Entry: typeof import('../database/models/ServiceEnvEntry').default;
};
let user = 0;
let shop = 0;
let blog = 0;

interface World {
  servers: FakeServers;
  instances: Instances;
  attachments: Attachments;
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
  return {
    servers,
    instances,
    attachments: m.attachments.createAttachments({ instances, registry: servers.registry }),
  };
};

const refusalOf = async (work: Promise<unknown>): Promise<{ code: string; message: string }> =>
  work.then(
    () => ({ code: 'accepted', message: '' }),
    (error: unknown) => ({
      code: (error as { code?: string }).code ?? 'none',
      message: error instanceof Error ? error.message : String(error),
    }),
  );

// What a failed edit must leave as it was: the rows the view shows, and the server's databases.
const stateOf = async (
  w: World,
  server: FakeServer,
): Promise<{
  rows: Array<Pick<AttachmentView, 'databases' | 'env'>>;
  onServer: Array<string>;
}> => ({
  rows: (await w.attachments.list(user, shop)).map(({ databases, env }) => ({ databases, env })),
  onServer: [...server.databases].sort(),
});

/*
 * Shop on the shared MySQL with shop, shop2 and shop3, an extra SHOP2_URL carrying shop2, and on the
 * server shop2's scratch database and a session copy; Blog beside it with blog.
 */
const shopWorld = async (): Promise<{
  w: World;
  view: AttachmentView;
  server: FakeServer;
  extra: number;
}> => {
  const w = world();
  const first = await w.attachments.attach(user, shop, {
    service: 'mysql',
    databases: ['shop', 'shop2', 'shop3'],
  });
  await w.attachments.attach(user, blog, { service: 'mysql', databases: ['blog'] });
  const view = await w.attachments.update(user, first.id, {
    add: [{ envName: 'SHOP2_URL', carries: 'url', database: 'shop2', label: 'Second shop' }],
  });
  const server = w.servers.at(view.instance.port);
  server.databases.add('shop2_test');
  server.databases.add('shop2_s0123456789ab');
  const extra = view.env.find(({ envName }) => envName === 'SHOP2_URL')?.id ?? 0;
  return { w, view, server, extra };
};

beforeAll(async () => {
  db = await startScratchDatabase();
  fake = await startFakeDaemon();
  const { default: User } = await import('../database/models/User');
  const { default: Project } = await import('../database/models/Project');
  user = (await User.create({ email: 'remove-db@test.local', password: 'unused', name: 'a' })).id;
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
    settings: await import('../modules/services/settings'),
    store: await import('../modules/secrets/store'),
    Database: (await import('../database/models/ServiceDatabase')).default,
    Entry: (await import('../database/models/ServiceEnvEntry')).default,
  };
});

beforeEach(async () => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(`DELETE FROM "serviceAttachments"; DELETE FROM "secrets";
    DELETE FROM "serviceInstances"; DELETE FROM "serviceSettings"`);
  for (const service of ['mysql', 'dragonfly']) {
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

describe("removing an attachment's database", () => {
  // High tier (each refusal of removeDatabases, with its code, changing nothing in the hub or on
  // the server). Bug caught: a removal of the first database (the default variables would point at
  // nothing), of a name the attachment does not have or names twice, of a database a kept or a
  // newly added variable still carries (its row would go with the database's by cascade, silently),
  // one while a session of the project holds the instance (its agent's database dropped under it),
  // or one on a service with no databases.
  test.each([
    ['its first database', { removeDatabases: ['shop'] }, 'databaseFixed', 'first database'],
    ['a name it does not have', { removeDatabases: ['blog'] }, 'databaseFixed', 'not one of'],
    ['a name twice', { removeDatabases: ['shop3', 'shop3'] }, 'databaseFixed', 'listed twice'],
    [
      'one a kept variable carries',
      { removeDatabases: ['shop2'] },
      'databaseCarried',
      'SHOP2_URL still carries "shop2"',
    ],
    [
      'one an added variable carries',
      {
        removeDatabases: ['shop3'],
        add: [{ envName: 'SHOP3_DB', carries: 'database', database: 'shop3' }],
      },
      'databaseCarried',
      'SHOP3_DB still carries "shop3"',
    ],
    [
      'one while a session holds it',
      { removeDatabases: ['shop3'], lease: true },
      'attachmentInUse',
      'an untitled session',
    ],
  ] as const)('refuses %s', async (_name, change, code, says) => {
    const { w, view, server } = await shopWorld();
    const lease =
      'lease' in change
        ? w.instances.acquireLease(
            view.instance.id,
            m.attachments.holderOf(shop, `session:${crypto.randomUUID()}`),
          )
        : null;
    const before = await stateOf(w, server);
    const { lease: _lease, ...patch } = { lease: false, ...change };
    const refused = await refusalOf(w.attachments.update(user, view.id, patch));
    lease?.release();
    expect(refused.code).toBe(code);
    expect(refused.message).toContain(says);
    expect(await stateOf(w, server)).toEqual(before);
  });

  // High tier. Bug caught: a removeDatabases on Dragonfly (no databases) that reaches the drop.
  test('refuses a service with no databases', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'dragonfly' });
    expect(
      (await refusalOf(w.attachments.update(user, view.id, { removeDatabases: ['x'] }))).code,
    ).toBe('databaseNameInvalid');
  });

  // High tier (data loss across projects; the cascade). Bug caught: a removal that leaves the
  // database's scratch database or a session copy behind, or drops another attachment's database
  // that extends the removed name (`shop2_test` owned by Blog); one that keeps the project user's
  // grant on the removed name (it would reach a database another project attaches under it later);
  // a removal and an extra's removal in one patch refused although nothing would carry the database
  // after it; a variable deleted by the cascade beyond the one the patch removes; and an add after a
  // removal that takes a position still in use (the unique key fails the write).
  test('drops it with its scratch and session copies, keeps the others, and frees the position', async () => {
    const { w, view, server, extra } = await shopWorld();
    const blogView = (await w.attachments.list(user, blog))[0];
    // another attachment owns a name extending shop2 (a row the collision rule would now refuse)
    await m.Database.create({
      attachmentId: blogView?.id ?? 0,
      instanceId: view.instance.id,
      name: 'shop2_test',
      position: 1,
    });
    const entriesBefore = await m.Entry.count({ where: { attachmentId: view.id } });
    const result = await w.attachments.update(user, view.id, {
      remove: [extra],
      removeDatabases: ['shop2'],
    });
    expect([result.databases, [...result.dropped].sort()]).toEqual([
      ['shop', 'shop3'],
      ['shop2', 'shop2_s0123456789ab'],
    ]);
    expect([...server.databases].sort()).toEqual([
      'blog',
      'mysql',
      'shop',
      'shop2_test',
      'shop3',
      'sys',
    ]);
    expect([...(server.grants.get('shop2') ?? [])]).toEqual([]);
    expect(await m.Entry.count({ where: { attachmentId: view.id } })).toBe(entriesBefore - 1);
    expect(
      result.env.flatMap(({ isDefault, database }) =>
        isDefault && database !== null ? [database] : [],
      ),
    ).toEqual(['shop', 'shop']);
    const added = await w.attachments.update(user, view.id, { addDatabases: ['shop4'] });
    expect(added.databases).toEqual(['shop', 'shop3', 'shop4']);
  });

  // High tier (all or nothing as far as the server allows). Bug caught: a drop that fails midway
  // (a client holding a lock on a scratch database) leaving the rows pointing at a database it
  // already dropped, or its rows deleted anyway; and rows that fail to write after the drop (a typed
  // secret took a renamed variable's name meanwhile) leaving the attachment naming a database the
  // server no longer has.
  test.each([['the drop fails midway'], ['the rows fail after the drop']] as const)(
    'puts the server back when %s',
    async (how) => {
      const { w, view, server, extra } = await shopWorld();
      const before = await stateOf(w, server);
      server.databases.add('shop3_t1');
      if (how === 'the drop fails midway') {
        w.servers.failDrop.add('shop3_t1');
      } else {
        w.servers.beforeDrop.run = async () => {
          await m.store.createSecret(user, {
            kind: 'project',
            projectId: shop,
            envName: 'TAKEN_LATER',
            name: 'Typed',
            value: 'typed-value-123',
          });
        };
      }
      const refused = await refusalOf(
        w.attachments.update(user, view.id, {
          removeDatabases: ['shop3'],
          rename: [{ id: extra, envName: 'TAKEN_LATER' }],
        }),
      );
      expect(refused.code).toBe(how === 'the drop fails midway' ? 'editFailed' : 'envNameSecret');
      const after = await stateOf(w, server);
      expect(after.rows).toEqual(before.rows);
      // shop3 is back (empty) and granted; its scratch database is what the drop did not reach
      expect(server.databases.has('shop3')).toBe(true);
      expect([...(server.grants.get('shop3') ?? [])]).toEqual([`hub_p${shop}`]);
    },
  );
});
