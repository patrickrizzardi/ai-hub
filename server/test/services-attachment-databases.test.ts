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
  Secret: typeof import('../database/models/Secret').default;
};
let user = 0;
let shop = 0;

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
 * Shop on its MySQL with shop, shop2 and shop3, an extra SHOP2_URL carrying shop2, and on the
 * server shop2's scratch database and a session copy.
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
  m = {
    attachments: await import('../modules/services/attachments'),
    instances: await import('../modules/services/instances'),
    runtime: await import('../modules/services/runtimeEnv'),
    settings: await import('../modules/services/settings'),
    store: await import('../modules/secrets/store'),
    Attachment: (await import('../database/models/ServiceAttachment')).default,
    Database: (await import('../database/models/ServiceDatabase')).default,
    Entry: (await import('../database/models/ServiceEnvEntry')).default,
    Secret: (await import('../database/models/Secret')).default,
  };
});

afterAll(async () => {
  await fake.stop();
  await db.stop();
});

// The user of one of an attachment's databases (each database has its own).
const databaseUser = async (attachmentId: number, name: string): Promise<string> =>
  (await m.Database.findOne({ where: { attachmentId, name } }))?.dbUser ?? '';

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
  // database's scratch database (`shop2_test`) or a session copy behind; one that keeps the user's
  // grants on the removed name or on a session copy its agent already dropped (they would reach a
  // database another project attaches under that name later; the fake revokes what MySQL's drop
  // does, and the smoke shows the real REVOKE); a removal and an extra's removal in one patch
  // refused although nothing would carry the database after it; a variable deleted by the cascade
  // beyond the one the patch removes; and an add after a removal that takes a position still in use
  // (the unique key fails the write).
  test('drops it with its scratch and session copies, keeps the others, and frees the position', async () => {
    const { w, view, server, extra } = await shopWorld();
    // a session copy its agent dropped, whose grant MySQL keeps
    server.grants.set('shop2_s99999999999a', new Set([await databaseUser(view.id, 'shop2')]));
    const entriesBefore = await m.Entry.count({ where: { attachmentId: view.id } });
    const removedRow = await m.Database.findOne({
      where: { attachmentId: view.id, name: 'shop2' },
    });
    const result = await w.attachments.update(user, view.id, {
      remove: [extra],
      removeDatabases: ['shop2'],
    });
    // its own user and its own sealed password went with it (a live user nobody can name, or a
    // secret left behind, would outlive the database)
    expect([
      server.users.has(removedRow?.dbUser ?? ''),
      await m.Secret.count({ where: { id: removedRow?.secretId ?? 0 } }),
    ]).toEqual([false, 0]);
    // shop2's scratch database and its session copy go with it
    expect([result.databases, [...result.dropped].sort()]).toEqual([
      ['shop', 'shop3'],
      ['shop2', 'shop2_s0123456789ab', 'shop2_test'],
    ]);
    expect(projectDatabases(server)).toEqual(['shop', 'shop3']);
    expect([
      [...(server.grants.get('shop2') ?? [])],
      [...(server.grants.get('shop2_s99999999999a') ?? [])],
      [...(server.grants.get('shop3') ?? [])],
    ]).toEqual([[], [], [await databaseUser(view.id, 'shop3')]]);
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
    // each scratch database is made by the user of the database it belongs to (the longest name it
    // extends): each database has a role of its own
    for (const scratch of ['shop_t1', 'shop_test_t1']) {
      const owner = [...databases]
        .filter((name) => scratch.startsWith(`${name}_`))
        .toSorted((a, b) => b.length - a.length)[0];
      ownedBy(server, await databaseUser(view.id, owner ?? ''), scratch);
    }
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
      expect([...(server.grants.get('shop3') ?? [])]).toEqual([
        await databaseUser(view.id, 'shop3'),
      ]);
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
      // the putting back's provision fails: set once the edit's own provision has run
      w.servers.failNext.message = 'out of disk';
    };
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

describe("each database's own user and password", () => {
  beforeEach(reset);

  afterEach(() => {
    for (const instances of made.splice(0)) instances.close();
  });

  // High tier (authz between databases; a retried write). Bug caught: two databases of one
  // attachment sharing a user or a password, a database's user granted a sibling database, a
  // password the hub never sealed; a launch's url for the second database carrying the first's
  // user or password, or a password left out of the redactor; a start that provisions again making
  // a new user or rotating a sealed password, so the variables a running agent holds stop working.
  test('an attach seals one per database, a launch hands each out, and a restart keeps them', async () => {
    const { w, view, server } = await shopWorld();
    const rows = await m.Database.findAll({
      where: { attachmentId: view.id },
      order: [['position', 'ASC']],
    });
    const users = rows.map(({ dbUser }) => dbUser);
    expect(users).toEqual([
      view.user,
      `hub_p${shop}_d${rows[1]?.id ?? 0}`,
      `hub_p${shop}_d${rows[2]?.id ?? 0}`,
    ]);
    expect([
      new Set(rows.map(({ secretId }) => secretId)).size,
      rows[0]?.secretId === (await m.Attachment.findByPk(view.id))?.secretId,
      rows.map(({ name }) => [...(server.grants.get(name) ?? [])]),
    ]).toEqual([3, true, users.map((one) => [one])]);
    const passwords = users.map((one) => server.users.get(one) ?? '');
    expect(new Set(passwords).size).toBe(3);
    const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
    launch.release();
    expect([
      launch.env['DB_USER'],
      launch.env['DB_PASSWORD'],
      launch.env['SHOP2_URL']?.includes(`${users[1] ?? ''}:${passwords[1] ?? ''}@`),
      passwords.every((one) => launch.secretsForRedaction.some(({ value }) => value === one)),
    ]).toEqual([users[0], passwords[0], true, true]);
    const sealed = rows.map(({ secretId }) => secretId);
    await w.instances.stop(view.instance.id).done;
    await w.instances.ensureRunning(view.instance.id);
    const after = await m.Database.findAll({
      where: { attachmentId: view.id },
      order: [['position', 'ASC']],
    });
    expect([
      after.map(({ secretId }) => secretId),
      users.map((one) => server.users.get(one)),
      [...server.users.keys()].filter((one) => one.startsWith(`hub_p${shop}`)).length,
    ]).toEqual([sealed, passwords, 3]);
  });

  // High tier (migration 89's rows on a server that keeps running). Bug caught: a database whose
  // password was never sealed handed to a launch with no user on the server behind it; its user
  // made with a password the hub then seals differently; the database left with the attachment's
  // own user (still reachable from the first database's credentials) instead of moved to its own.
  /*
   * Puts every database of the attachment but the first back as migration 89 leaves it: no sealed
   * password, its own user not made, and the attachment's own user holding it (MySQL's grants on it
   * and its scratch pattern, Postgres's ownership). Answers those databases' rows.
   */
  const asMigrated = async (
    view: AttachmentView,
    server: FakeServer,
  ): Promise<Array<{ id: number; name: string; dbUser: string }>> => {
    const rows = (
      await m.Database.findAll({ where: { attachmentId: view.id }, order: [['position', 'ASC']] })
    ).slice(1);
    const { sequelize } = await import('../database/models');
    await m.Attachment.update({ provisioned: false }, { where: { id: view.id } });
    for (const row of rows) {
      await sequelize.query(`UPDATE "serviceDatabases" SET "secretId" = NULL WHERE "id" = :id`, {
        replacements: { id: row.id },
      });
      await m.Secret.destroy({ where: { id: row.secretId ?? 0 } });
      server.users.delete(row.dbUser);
      server.grants.set(row.name, new Set([view.user]));
      server.owners.set(row.name, view.user);
    }
    return rows.map(({ id, name, dbUser }) => ({ id, name, dbUser }));
  };

  // High tier (migration 89's rows on a server that keeps running). Bug caught: a database whose
  // password was never sealed handed to a launch with no user on the server behind it; its user
  // made with a password the hub then seals differently; the database left with the attachment's
  // own user (still reachable from the first database's credentials) instead of moved to its own.
  test('a database with no sealed password gets one, its user and its database at the next launch', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['shop', 'reports'],
    });
    const server = w.servers.at(view.instance.port);
    const [row] = await asMigrated(view, server);
    const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
    launch.release();
    const sealed = await m.Database.findByPk(row?.id ?? 0);
    const opened = await (
      await import('../modules/secrets/serviceSecrets')
    ).openServiceSecrets(user, [sealed?.secretId ?? 0]);
    expect([
      sealed?.secretId === null,
      server.users.get(row?.dbUser ?? ''),
      [...(server.grants.get('reports') ?? [])],
    ]).toEqual([false, opened.get(sealed?.secretId ?? 0), [row?.dbUser ?? '']]);
  });

  // High tier (the convergent step, pinned). Every password sealed, no failure recorded, the
  // attachment not marked provisioned (as the migration that added the mark leaves every row), and
  // the server wrong: a database owned (Postgres) or granted (MySQL) by the attachment's own user
  // instead of its own. Bug caught: a launch that provisions only what is unsealed or marked failed,
  // handing out a database's credentials while another of the project's users still holds it and
  // its own cannot reach it.
  test.each(['postgres', 'mysql'] as const)(
    "a launch makes a sealed, unfailed, unmarked database its own user's again: %s",
    async (service) => {
      const w = world();
      const view = await w.attachments.attach(user, shop, {
        service,
        databases: ['main', 'reports'],
      });
      const server = w.servers.at(view.instance.port);
      const own = await databaseUser(view.id, 'reports');
      const before = await m.Database.findOne({
        where: { attachmentId: view.id, name: 'reports' },
      });
      server.owners.set('reports', view.user);
      server.grants.set('reports', new Set([view.user]));
      await m.Attachment.update({ provisioned: false }, { where: { id: view.id } });
      const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
      launch.release();
      const after = await m.Database.findOne({ where: { attachmentId: view.id, name: 'reports' } });
      expect([
        before?.secretId !== null && after?.secretId === before?.secretId,
        (await m.Attachment.findByPk(view.id))?.failure,
        service === 'postgres' ? server.owners.get('reports') : granteesOn(server, 'reports'),
      ]).toEqual([true, null, service === 'postgres' ? own : [own]]);
    },
  );

  // High tier (convergence after a partial failure). Bug caught: a launch whose provisioning stopped
  // at a later database (the service refused that one's user) leaving the earlier ones half moved,
  // and a retry that decides from what was sealed or recorded, finds nothing to do and keeps them on
  // the attachment's user; the retry rotating a password it sealed the first time.
  test('a launch that fails at a later database converges on the next one', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'postgres',
      databases: ['app', 'reports', 'archive'],
    });
    const server = w.servers.at(view.instance.port);
    const rows = await asMigrated(view, server);
    const last = rows.at(-1)?.dbUser ?? '';
    w.servers.failFor.add(last);
    const quiet = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const failed = await refusalOf(
        w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null }),
      );
      const sealed = (await m.Database.findAll({ where: { attachmentId: view.id } })).map(
        ({ secretId }) => secretId,
      );
      w.servers.failFor.delete(last);
      const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
      launch.release();
      const after = await m.Database.findAll({ where: { attachmentId: view.id } });
      expect([
        failed.code,
        after.map(({ secretId }) => secretId),
        rows.map(({ name }) => server.owners.get(name)),
        rows.every(({ dbUser }) => server.users.has(dbUser)),
      ]).toEqual(['attachmentBroken', sealed, rows.map(({ dbUser }) => dbUser), true]);
    } finally {
      quiet.mockRestore();
    }
  });

  // High tier (a migrated attachment edited before any launch). Bug caught: an edit that removes a
  // database migration 89 left on the attachment's user acting through a per-database user the
  // server does not have, or leaving the attachment's user granted the name and its scratch pattern
  // (`reports`, `reports\_%`), which would reach a database of that name made later for another of
  // the project's users; an edit that adds a database leaving the migrated one with no user of its own.
  test('an edit of a migrated attachment makes its users first, and a removal leaves no grant behind', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['shop', 'reports', 'ledger'],
    });
    const server = w.servers.at(view.instance.port);
    const [reports, ledger] = await asMigrated(view, server);
    server.grants.set('reports_x', new Set([view.user]));
    await w.attachments.update(user, view.id, { removeDatabases: ['reports'] });
    const after = await w.attachments.update(user, view.id, { addDatabases: ['notes'] });
    const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
    launch.release();
    expect([
      granteesOn(server, 'reports'),
      granteesOn(server, 'reports_x'),
      server.users.has(reports?.dbUser ?? ''),
      server.users.has(ledger?.dbUser ?? ''),
      [...(server.grants.get('ledger') ?? [])],
      after.databases,
    ]).toEqual([[], [], false, true, [ledger?.dbUser ?? ''], ['shop', 'ledger', 'notes']]);
  });

  // High tier (a crashed attach). Bug caught: the next attach of the same names finding the
  // databases a crash between its provisioning and its rows left (owned, or granted, by per-database
  // users nobody holds a password for) and leaving them with those users, so its own users cannot
  // reach them.
  test('an attach after a crash between provisioning and rows takes the databases back', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['crm', 'crmleads'],
    });
    const server = w.servers.at(view.instance.port);
    const strays = (await m.Database.findAll({ where: { attachmentId: view.id } })).map(
      ({ dbUser }) => dbUser,
    );
    // the crash: the server kept what the attach made, the rows never landed
    const { sequelize } = await import('../database/models');
    await sequelize.query(`DELETE FROM "serviceAttachments" WHERE "id" = :id`, {
      replacements: { id: view.id },
    });
    const again = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['crm', 'crmleads'],
    });
    const users = (
      await m.Database.findAll({ where: { attachmentId: again.id }, order: [['position', 'ASC']] })
    ).map(({ dbUser }) => dbUser);
    expect([
      granteesOn(server, 'crm'),
      granteesOn(server, 'crmleads'),
      strays
        .filter((one) => !users.includes(one))
        .some((one) => [...server.grants.values()].some((granted) => granted.has(one))),
    ]).toEqual([[users[0] ?? ''], [users[1] ?? ''], false]);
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
   * database `analytics_t1`; on MySQL an orphan of the project's own that the edit takes back. Bug caught, one per row: the put-back dropping that database (with its scratch database,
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
      // Postgres: still owned by the attachment's own role, the takeover given back; MySQL: its
      // grant given back
      service === 'postgres' ? [server.owners.get(kept)] : granteesOn(server, kept),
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
      'the server refused the statement.',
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
    const { refuseUpdates } = await import('./refuseWrites');
    const allowWrites =
      how === 'marker'
        ? await refuseUpdates({
            name: `refuseMarkerOf${view.id}`,
            table: 'serviceAttachments',
            when: `OLD."id" = ${view.id} AND OLD."failure" IS NULL AND NEW."failure" IS NOT NULL`,
            message: 'the hub lost its database',
          })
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
      await allowWrites?.();
    }
  });
});

describe('a user is made after its row, and a marked attachment is provisioned once', () => {
  beforeEach(reset);

  afterEach(() => {
    for (const instances of made.splice(0)) instances.close();
  });

  // The rows and the mark as they stand when the server finishes making the next user.
  const rowsAtProvision = (w: World): { seen: Array<{ rows: number; marked: boolean }> } => {
    const record: { seen: Array<{ rows: number; marked: boolean }> } = { seen: [] };
    w.servers.afterProvision.run = async () => {
      record.seen.push({
        rows: await m.Database.count(),
        marked: (await m.Attachment.findOne())?.provisioned ?? true,
      });
    };
    return record;
  };

  // High tier (data integrity: a user no row names). Bug caught: an attach that makes its users
  // before writing its rows, so a crash between the two leaves users on the server that nothing
  // names, which no provision from the rows ever finds.
  test('an attach has written its rows, unmarked, when its first user is made', async () => {
    const w = world();
    const record = rowsAtProvision(w);
    const view = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['shop', 'reports'],
    });
    expect([record.seen, (await m.Attachment.findByPk(view.id))?.provisioned]).toEqual([
      [{ rows: 2, marked: false }],
      true,
    ]);
  });

  // High tier (data integrity: a user no row names). Bug caught: an edit that adds a database making
  // its user before its row exists, so a crash between the two leaves a user nothing names.
  test("an edit that adds a database has written the database's row when its user is made", async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    const record: { seen: Array<{ rows: number; marked: boolean }> } = { seen: [] };
    w.servers.afterProvision.run = async () => {
      // the edit's first provision remakes the attachment's own users; the next is the new user's
      w.servers.afterProvision.run = async () => {
        record.seen.push({
          rows: await m.Database.count(),
          marked: (await m.Attachment.findOne())?.provisioned ?? true,
        });
      };
    };
    await w.attachments.update(user, view.id, { addDatabases: ['reports'] });
    expect([record.seen, (await m.Attachment.findByPk(view.id))?.provisioned]).toEqual([
      [{ rows: 2, marked: false }],
      true,
    ]);
  });

  // High tier (data integrity: a failed edit's row). Bug caught: an edit whose new user could not be
  // made leaving the new database's row behind, so the attachment names a database it never got.
  test('an edit whose new user cannot be made leaves no row for it', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    w.servers.afterProvision.run = async () => {
      w.servers.failNext.message = 'ERROR: GRANT was refused';
      w.servers.failNext.after = true;
    };
    const refused = await refusalOf(
      w.attachments.update(user, view.id, { addDatabases: ['reports'] }),
    );
    expect([
      refused.code,
      (await w.attachments.list(user, shop)).map(({ databases }) => databases),
      await m.Database.count(),
      (await m.Attachment.findByPk(view.id))?.provisioned,
    ]).toEqual(['editFailed', [['shop']], 1, true]);
  });

  // High tier (provisioning on every launch). Bug caught: every launch and every restart's first
  // launch making each attachment's users again, an admin round trip per database, though nothing
  // about its rows changed since they were made.
  test('a launch of a marked attachment makes no user, and a restart makes them once', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, {
      service: 'mysql',
      databases: ['shop', 'reports'],
    });
    const provisions = (): number => w.servers.provisions.length;
    const atAttach = provisions();
    for (let launches = 0; launches < 2; launches += 1) {
      const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
      launch.release();
    }
    const afterLaunches = provisions();
    w.servers.wipe(view.instance.port);
    await w.instances.stop(view.instance.id).done;
    await w.instances.ensureRunning(view.instance.id);
    const afterRestart = provisions();
    const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
    launch.release();
    expect([
      afterLaunches - atAttach,
      afterRestart - afterLaunches,
      provisions() - afterRestart,
    ]).toEqual([0, 2, 0]);
  });

  // High tier (data integrity: a user no row names). Bug caught: an edit whose new user cannot be
  // made, and whose made databases cannot be taken back, deleting the new database's row anyway, so
  // the user it made stays on the server with nothing naming it and no launch ever finds it.
  test('an edit that cannot take back its new database keeps the row, which the next launch makes', async () => {
    const w = world();
    const view = await w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] });
    w.servers.afterProvision.run = async () => {
      w.servers.failNext.message = 'ERROR: GRANT was refused';
      w.servers.failNext.after = true;
      w.servers.failDrop.add('reports');
    };
    const refused = await refusalOf(
      w.attachments.update(user, view.id, { addDatabases: ['reports'] }),
    );
    const kept = [
      refused.code,
      (await m.Database.findAll({ where: { attachmentId: view.id } })).map(({ name }) => name),
      (await m.Attachment.findByPk(view.id))?.provisioned,
    ];
    w.servers.failDrop.clear();
    const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
    launch.release();
    expect([
      kept,
      (await m.Attachment.findByPk(view.id))?.provisioned,
      w.servers.at(view.instance.port).databases.has('reports'),
    ]).toEqual([['editFailed', ['shop', 'reports'], false], true, true]);
  });

  // High tier (data integrity: a user no row names). Bug caught: an attach whose provision failed
  // and whose users cannot be taken back deleting its rows, leaving users on the server that nothing
  // names, or leaving the rows unmarked so no launch makes them again.
  test('an attach that cannot take back its users keeps its rows, failed, and a launch makes them', async () => {
    const w = world();
    w.servers.failNext.message = 'ERROR: GRANT was refused';
    w.servers.failNext.after = true;
    w.servers.failDrop.add('shop');
    const refused = await refusalOf(
      w.attachments.attach(user, shop, { service: 'mysql', databases: ['shop'] }),
    );
    const row = await m.Attachment.findOne();
    const kept = [refused.code, await m.Database.count(), row?.provisioned, row?.failure !== null];
    w.servers.failDrop.clear();
    const launch = await w.runtime.projectRuntimeEnv(shop, { consumer: 'hub', sessionId: null });
    launch.release();
    const after = await m.Attachment.findOne();
    expect([kept, after?.provisioned, after?.failure]).toEqual([
      ['provisionFailed', 1, false, true],
      true,
      null,
    ]);
  });
});
