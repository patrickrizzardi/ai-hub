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
import type { AttachmentView } from '../../shared/validation/ServiceAttachment';
import type { Attachments } from '../modules/services/attachments';
import { createDaemon } from '../modules/services/daemon';
import type { Instances } from '../modules/services/instances';
import type { RuntimeEnvs } from '../modules/services/runtimeEnv';
import { createFakeServers, granteesOn, ownedBy } from './fakeServiceServers';
import type { FakeServer, FakeServers } from './fakeServiceServers';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Removing one database from an attachment (PATCH /service-attachments/:id removeDatabases,
 * modules/services/attachmentEdit.ts) against a real scratch database, the real daemon client over
 * a fake Engine API and the definitions with their servers faked at the wire (fakeServiceServers.ts,
 * whose drop decides with the rule every real definition's does, definition.ts databasesToDrop,
 * and revokes the grants MySQL's revokes). High tier throughout: this drops a project's data, on a
 * server it may share with other projects. The real servers' drops and MySQL's REVOKE are driven by
 * scripts/services-smoke-remove.ts, and Postgres's choice of what to drop, read from its catalog, by
 * services-provision.test.ts.
 */

let db: ScratchDatabase;
let fake: FakeDaemon;
let m: {
  attachments: typeof import('../modules/services/attachments');
  instances: typeof import('../modules/services/instances');
  runtime: typeof import('../modules/services/runtimeEnv');
  settings: typeof import('../modules/services/settings');
  store: typeof import('../modules/secrets/store');
  Attachment: typeof import('../database/models/ServiceAttachment').default;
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

const refusalOf = async (
  work: Promise<unknown>,
): Promise<{ code: string; message: string; issues: Array<string> }> =>
  work.then(
    () => ({ code: 'accepted', message: '', issues: [] }),
    (error: unknown) => ({
      code: (error as { code?: string }).code ?? 'none',
      message: error instanceof Error ? error.message : String(error),
      issues: ((error as { issues?: Array<{ path: string }> }).issues ?? []).map(
        ({ path }) => path,
      ),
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

// The databases a fake server holds, its own system ones left out.
const projectDatabases = (server: FakeServer): Array<string> =>
  [...server.databases].filter((name) => name !== 'mysql' && name !== 'sys').sort();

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

const reset = async (): Promise<void> => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(`DELETE FROM "serviceAttachments"; DELETE FROM "secrets";
    DELETE FROM "serviceInstances"; DELETE FROM "serviceSettings"`);
  for (const service of ['postgres', 'mysql', 'dragonfly']) {
    await m.settings.updateServiceSettings(service, { enabled: true });
  }
  fake.containers.clear();
  fake.volumes.clear();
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
    runtime: await import('../modules/services/runtimeEnv'),
    settings: await import('../modules/services/settings'),
    store: await import('../modules/secrets/store'),
    Attachment: (await import('../database/models/ServiceAttachment')).default,
    Database: (await import('../database/models/ServiceDatabase')).default,
    Entry: (await import('../database/models/ServiceEnvEntry')).default,
  };
});

afterAll(async () => {
  await fake.stop();
  await db.stop();
});

describe("removing an attachment's database: refusals", () => {
  // a world of its own per refusal, so a row that changes something fails alone, by its name
  beforeEach(reset);

  afterEach(() => {
    for (const instances of made.splice(0)) instances.close();
  });

  // High tier (each refusal of removeDatabases, with its code, changing nothing in the hub or on
  // the server). Bug caught: a removal of the first database (the default variables would point at
  // nothing), of a name the attachment does not have or names twice, of a database a kept or a
  // newly added variable still carries (its row would go with the database's by cascade, silently),
  // or one while a session of the project holds the instance (its agent's database dropped under it).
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
});

describe("removing an attachment's database", () => {
  beforeEach(reset);

  afterEach(() => {
    for (const instances of made.splice(0)) instances.close();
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
  // grants on the removed name or on a session copy its agent already dropped (they would reach a
  // database another project attaches under that name later; the fake revokes what MySQL's drop
  // does, and the smoke shows the real REVOKE); a removal and an extra's removal in one patch
  // refused although nothing would carry the database after it; a variable deleted by the cascade
  // beyond the one the patch removes; and an add after a removal that takes a position still in use
  // (the unique key fails the write).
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
    // a session copy its agent dropped, whose grant MySQL keeps
    server.grants.set('shop2_s99999999999a', new Set([`hub_p${shop}`]));
    const entriesBefore = await m.Entry.count({ where: { attachmentId: view.id } });
    const result = await w.attachments.update(user, view.id, {
      remove: [extra],
      removeDatabases: ['shop2'],
    });
    expect([result.databases, [...result.dropped].sort()]).toEqual([
      ['shop', 'shop3'],
      ['shop2', 'shop2_s0123456789ab'],
    ]);
    expect(projectDatabases(server)).toEqual(['blog', 'shop', 'shop2_test', 'shop3']);
    expect([
      [...(server.grants.get('shop2') ?? [])],
      [...(server.grants.get('shop2_s99999999999a') ?? [])],
      [...(server.grants.get('shop3') ?? [])],
    ]).toEqual([[], [], [`hub_p${shop}`]]);
    expect(await m.Entry.count({ where: { attachmentId: view.id } })).toBe(entriesBefore - 1);
    expect(
      result.env.flatMap(({ isDefault, database }) =>
        isDefault && database !== null ? [database] : [],
      ),
    ).toEqual(['shop', 'shop']);
    // the commit put the removal's crash marker back to the attachment's own failure (none)
    expect((await m.Attachment.findByPk(view.id))?.failure).toBeNull();
    const added = await w.attachments.update(user, view.id, { addDatabases: ['shop4'] });
    expect(added.databases).toEqual(['shop', 'shop3', 'shop4']);
  });

  /*
   * High tier (data loss within one attachment; Postgres lets one attachment hold `shop` and
   * `shop_test`). Bug caught, one per row: a removal of `shop` that also drops a database the
   * attachment keeps because its name extends `shop`, or that database's own scratch database; one
   * that drops the first database (`shop_main`), which every default variable carries; an edit
   * that adds `shop_v2` and removes `shop` dropping the database it has just made.
   */
  test.each<[string, Array<string>, Record<string, Array<string>>, Array<string>, Array<string>]>([
    [
      'a kept database that extends it',
      ['app', 'shop', 'shop_test'],
      { removeDatabases: ['shop'] },
      ['shop', 'shop_t1'],
      ['app', 'shop_test', 'shop_test_t1'],
    ],
    [
      'the first database, which extends it',
      ['shop_main', 'shop'],
      { removeDatabases: ['shop'] },
      ['shop', 'shop_t1', 'shop_test_t1'],
      ['shop_main'],
    ],
    [
      'a database the same edit adds',
      ['app', 'shop'],
      { addDatabases: ['shop_v2'], removeDatabases: ['shop'] },
      ['shop', 'shop_t1', 'shop_test_t1'],
      ['app', 'shop_v2'],
    ],
  ])('on Postgres, keeps %s', async (_case, databases, patch, dropped, left) => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'postgres', databases });
    const server = w.servers.at(view.instance.port);
    ownedBy(server, view.user, 'shop_t1', 'shop_test_t1');
    const result = await w.attachments.update(user, view.id, patch);
    expect([[...result.dropped].sort(), projectDatabases(server)]).toEqual([dropped, left]);
  });

  // High tier (data loss in a failed edit's clean-up). Bug caught: the clean-up of an edit whose rows
  // failed dropping the added `shop` with every database that extends it, the attachment's existing
  // `shop_test` and its scratch database among them.
  test('on Postgres, the clean-up of a failed add keeps an existing database that extends it', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'postgres',
      databases: ['shop_test'],
    });
    const server = w.servers.at(view.instance.port);
    ownedBy(server, view.user, 'shop_test_t1');
    const entry = view.env.find(({ carries }) => carries === 'database')?.id ?? 0;
    w.servers.afterProvision.run = async () => {
      await m.store.createSecret(user, {
        kind: 'project',
        projectId: shop,
        envName: 'TAKEN_LATER',
        name: 'Typed',
        value: 'typed-value-123',
      });
    };
    const refused = await refusalOf(
      w.attachments.update(user, view.id, {
        addDatabases: ['shop'],
        rename: [{ id: entry, envName: 'TAKEN_LATER' }],
      }),
    );
    expect([refused.code, projectDatabases(server)]).toEqual([
      'envNameSecret',
      ['shop_test', 'shop_test_t1'],
    ]);
  });

  // High tier (all or nothing as far as the server allows, and an honest answer). Bug caught: a
  // drop that fails midway (a client holding a lock on a scratch database) leaving the rows pointing
  // at a database it already dropped, or its rows deleted anyway; rows that fail to write after the
  // drop (a typed secret took a renamed variable's name meanwhile) leaving the attachment naming a
  // database the server no longer has; either answer not saying the database lost its data, or a
  // refusal of the rows losing the field it names.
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
      expect([refused.code, refused.issues]).toEqual([
        'editFailed',
        how === 'the drop fails midway' ? [] : ['rename.0'],
      ]);
      expect(refused.message).toStartWith('"shop3" lost its data:');
      const after = await stateOf(w, server);
      expect(after.rows).toEqual(before.rows);
      // shop3 is back (empty) and granted; its scratch database is what the drop did not reach
      expect(server.databases.has('shop3')).toBe(true);
      expect([...(server.grants.get('shop3') ?? [])]).toEqual([`hub_p${shop}`]);
      expect((await m.Attachment.findByPk(view.id))?.failure).toBeNull();
    },
  );

  // High tier (data loss the owner is told about, and a hub that dies mid-removal). Bug caught: a
  // removal whose drop fails partway and whose putting back fails too, leaving rows that name a
  // database the server lost while the answer says it was made again, or an attachment not marked
  // broken, so the next launch hands the agent a database that is not there; a hub that dies between
  // the drop and the rows leaving the attachment unmarked the same way; the next launch not making
  // the lost database again, or keeping the attachment marked once it has.
  test('a removal whose putting back fails marks the attachment, and the next launch heals it', async () => {
    const { w, view, server, extra } = await shopWorld();
    w.servers.failDrop.add('shop3');
    let during: string | null | undefined;
    w.servers.beforeDrop.run = async () => {
      during = (await m.Attachment.findByPk(view.id))?.failure;
    };
    w.servers.failNext.message = 'out of disk';
    const refused = await refusalOf(
      w.attachments.update(user, view.id, {
        remove: [extra],
        removeDatabases: ['shop2', 'shop3'],
      }),
    );
    const marked = await m.Attachment.findByPk(view.id);
    expect([
      refused.code,
      server.databases.has('shop2'),
      marked?.failureKind,
      marked?.failure ?? '',
    ]).toEqual([
      'editFailed',
      false,
      'provision',
      expect.stringContaining('an edit that removed "shop2" and "shop3" stopped partway'),
    ]);
    expect(refused.message).toStartWith('"shop2" and "shop3" may have lost their data:');
    expect(refused.message).toContain('the next session start makes its databases again');
    expect(during).toContain('stopped before it finished');
    const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
    launch.release();
    expect([
      server.databases.has('shop2'),
      (await m.Attachment.findByPk(view.id))?.failure,
    ]).toEqual([true, null]);
  });
});

describe('a failed edit takes back only what it made', () => {
  beforeEach(reset);

  afterEach(() => {
    for (const instances of made.splice(0)) instances.close();
  });

  /*
   * High tier (data loss: the server's own data dropped by a failed edit while the answer says none
   * was lost; madeByAttempt.ts). An edit names a database that is already on the server and removes
   * another: on Postgres the agent's own `analytics` (its role has CREATEDB) with its scratch
   * database `analytics_t1`; on the shared MySQL an orphan of the project's own that the edit takes
   * back. Bug caught, one per row: the put-back dropping that database (with its scratch database,
   * by the scratch rule) or revoking its grant, because it was "added" by name, when the drop fails
   * or when the rows fail after it.
   */
  test.each([
    ['Postgres, the drop fails', 'postgres', 'drop'],
    ['Postgres, the rows fail after the drop', 'postgres', 'rows'],
    ['MySQL, the drop fails', 'mysql', 'drop'],
  ] as const)('keeps a database that was there before it: %s', async (_case, service, how) => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service, databases: ['app', 'gone'] });
    const server = w.servers.at(view.instance.port);
    const kept = service === 'postgres' ? 'analytics' : 'legacy';
    if (service === 'postgres') {
      ownedBy(server, view.user, 'analytics', 'analytics_t1');
    } else {
      // a crash's orphan of this project's, with its scratch database: its user alone is granted
      // it, so the edit takes it back
      server.databases.add('legacy').add('legacy_t1');
      server.grants.set('legacy', new Set([view.user]));
    }
    const entry = view.env.find(({ carries }) => carries === 'host')?.id ?? 0;
    if (how === 'drop') {
      w.servers.failDrop.add('gone');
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
        addDatabases: [kept],
        removeDatabases: ['gone'],
        ...(how === 'rows' ? { rename: [{ id: entry, envName: 'TAKEN_LATER' }] } : {}),
      }),
    );
    expect([
      refused.code,
      server.databases.has(kept),
      server.databases.has(`${kept}_t1`),
      granteesOn(server, kept),
      (await w.attachments.list(user, shop))[0]?.databases,
    ]).toEqual(['editFailed', true, true, [view.user], ['app', 'gone']]);
    expect(refused.message).toStartWith(
      how === 'drop'
        ? 'Nothing was removed and no database lost its data:'
        : '"gone" lost its data:',
    );
  });

  /*
   * High tier (an attachment shown healthy while its user and databases are missing). The instance
   * is stopped, so the edit starts it, and the start hook's provision fails (a transient refusal)
   * and records it on the attachment while the edit waits for the lock. Bug caught: the edit writing
   * back the failure it read before the start (none), so the next launch skips the retry and the
   * agent runs against a server with no user and no databases.
   */
  test("keeps a failure the instance's start recorded during the edit", async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'postgres',
      databases: ['shop', 'shop_b'],
    });
    await w.instances.stop(view.instance.id).done;
    w.servers.failNext.message = 'the database system is starting up';
    const result = await w.attachments.update(user, view.id, { removeDatabases: ['shop_b'] });
    const row = await m.Attachment.findByPk(view.id);
    expect([result.databases, row?.failureKind, row?.failure]).toEqual([
      ['shop'],
      'provision',
      expect.stringContaining('the database system is starting up'),
    ]);
  });

  /*
   * High tier (a database made with no row, granted to the project's live user). Bug caught, one per
   * row: a provision that made the first added database and then failed on the second leaving the
   * first on the server; a marker write that fails before the drop leaving the added database there.
   */
  test.each([
    ['the provision fails on the second added name', 'provision'],
    ["the removal's marker cannot be written", 'marker'],
  ] as const)('drops what it added when %s', async (_case, how) => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'postgres',
      databases: ['shop', 'shop_b'],
    });
    const server = w.servers.at(view.instance.port);
    const spy =
      how === 'marker'
        ? spyOn(m.Attachment, 'update').mockImplementationOnce(async () =>
            Promise.reject(new Error('the hub lost its database')),
          )
        : null;
    if (how === 'provision') w.servers.failCreate.add('shop_d');
    try {
      const refused = await refusalOf(
        w.attachments.update(user, view.id, {
          addDatabases: ['shop_c', 'shop_d'],
          ...(how === 'marker' ? { removeDatabases: ['shop_b'] } : {}),
        }),
      );
      expect([
        refused.code,
        projectDatabases(server),
        (await w.attachments.list(user, shop))[0]?.databases,
      ]).toEqual([
        how === 'provision' ? 'editFailed' : 'none',
        ['shop', 'shop_b'],
        ['shop', 'shop_b'],
      ]);
    } finally {
      spy?.mockRestore();
    }
  });
});
