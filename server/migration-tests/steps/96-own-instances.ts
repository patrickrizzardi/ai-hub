import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 96 (every service one instance per project, and the admin variables), over a shared
 * MySQL 8.0.96 instance two projects attach (each with a database), one of which also attaches
 * Dragonfly on its own instance and holds a typed secret named DB_ADMIN_USER. High tier
 * (migration; these rows decide which server a project's credentials reach, and which admin a
 * launch hands its agent). Each MySQL attachment moves, with its databases, to a new stopped
 * instance of its own project; the shared row stays, with no project and no attachment, for the
 * hub's reconcile to retire with its container and volume (nothing is lost from serviceInstances,
 * so no rowLoss); and every attachment gains its two admin variables.
 *
 * Earlier steps (76, 89) seeded shared MySQL attachments too, and they move the same way; the
 * assertions below look at this step's own rows.
 */

const fixture = { user: 0, shop: 0, blog: 0, shared: 0, onShop: 0, onBlog: 0, dragonfly: 0 };

const NONCE = Buffer.alloc(12, 1);

const serviceSecret = async (q: Queries, projectId: number): Promise<number> =>
  q.id(
    `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
       "multiline", "projectId", "createdAt", "updatedAt")
     VALUES ($1, 'service', $2, $3, $4, 1, false, $5, now(), now())`,
    [fixture.user, `svc ${crypto.randomUUID()}`, Buffer.alloc(20, 2), NONCE, projectId],
  );

// An attachment as the hub wrote it before 96, with its first database, or none for Dragonfly.
const attachment = async (
  q: Queries,
  at: { projectId: number; instanceId: number; service: string; version: string; shared: boolean },
  database: string | null,
): Promise<number> => {
  const secret = await serviceSecret(q, at.projectId);
  const id = await q.id(
    `INSERT INTO "serviceAttachments" ("userId", "projectId", "instanceId", "instanceProjectId",
       "service", "version", "dbUser", "secretId")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      fixture.user,
      at.projectId,
      at.instanceId,
      at.shared ? 0 : at.projectId,
      at.service,
      at.version,
      `hub_p${at.projectId}`,
      secret,
    ],
  );
  if (database !== null) {
    await q.id(
      `INSERT INTO "serviceDatabases" ("attachmentId", "instanceId", "name", "position",
         "projectId", "userId", "dbUser", "secretId")
       VALUES ($1, $2, $3, 0, $4, $5, $6, $7)`,
      [id, at.instanceId, database, at.projectId, fixture.user, `hub_p${at.projectId}`, secret],
    );
  }
  return id;
};

const errorOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'no error',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const instanceOf = async (db: Db, attachmentId: number): Promise<Record<string, unknown>> =>
  db.one(
    `SELECT i."id"::int AS "id", i."projectId"::int AS "projectId", i."service", i."version",
            i."state", a."instanceProjectId"::int AS "instanceProjectId",
            (SELECT array_agg(d."instanceId"::int) FROM "serviceDatabases" d
              WHERE d."attachmentId" = a."id") AS "databases"
       FROM "serviceAttachments" a JOIN "serviceInstances" i ON i."id" = a."instanceId"
      WHERE a."id" = $1`,
    [attachmentId],
  );

const step: Step = {
  declares: {
    columns: {
      'serviceAttachments.instanceId':
        "a MySQL attachment moves from the version's shared instance to its project's own",
      'serviceAttachments.instanceProjectId': 'follows the instance: its own project, never 0',
      'serviceDatabases.instanceId': "follows its attachment's instance",
    },
    constraints: {
      'serviceAttachments.serviceAttachments_instanceProject_check':
        "instanceProjectId is the attachment's own project: no attachment on a shared instance",
      'serviceEnvEntries.serviceEnvEntries_carries_check':
        'a variable may carry the instance admin too (adminUser, adminPassword)',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'own-instances');
    fixture.shop = await newProject(db, fixture.user, 'Shop96');
    fixture.blog = await newProject(db, fixture.user, 'Blog96');
    fixture.shared = await db.id(
      `INSERT INTO "serviceInstances" ("service", "version", "port") VALUES ('mysql', '8.0.96', 21960)`,
    );
    const shared = {
      instanceId: fixture.shared,
      service: 'mysql',
      version: '8.0.96',
      shared: true,
    };
    fixture.onShop = await attachment(db, { ...shared, projectId: fixture.shop }, 'shop96');
    fixture.onBlog = await attachment(db, { ...shared, projectId: fixture.blog }, 'blog96');
    const own = await db.id(
      `INSERT INTO "serviceInstances" ("service", "version", "projectId", "port")
       VALUES ('dragonfly', '1.38.0', $1, 21961)`,
      [fixture.shop],
    );
    fixture.dragonfly = await attachment(
      db,
      {
        projectId: fixture.shop,
        instanceId: own,
        service: 'dragonfly',
        version: '1.38.0',
        shared: false,
      },
      null,
    );
    await db.id(
      `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
         "multiline", "projectId", "envName", "createdAt", "updatedAt")
       VALUES ($1, 'project', 'Typed admin', $2, $3, 1, false, $4, 'DB_ADMIN_USER', now(), now())`,
      [fixture.user, Buffer.alloc(20, 3), NONCE, fixture.blog],
    );
  },

  // Bug caught: a MySQL attachment left on the shared instance, or two projects' moved onto one
  // instance; a database left on the old instance (its key to the attachment broken); a new
  // instance of another project, version or service, or one not stopped (the hub would think a
  // container runs); the shared row deleted (its container and volume orphaned in the daemon) or
  // still holding a project; an attachment still able to point at an instance of no project; an
  // attachment with no admin variables, a default name the project already gave a typed secret
  // (the launch would refuse it), or Dragonfly's under the database names.
  afterUp: async (db) => {
    const [shop, blog] = [
      await instanceOf(db, fixture.onShop),
      await instanceOf(db, fixture.onBlog),
    ];
    expect(
      [shop, blog].map(({ id, ...rest }) => ({ ...rest, own: id !== fixture.shared })),
    ).toEqual(
      [fixture.shop, fixture.blog].map((projectId) => ({
        projectId,
        service: 'mysql',
        version: '8.0.96',
        state: 'stopped',
        instanceProjectId: projectId,
        databases: [projectId === fixture.shop ? shop['id'] : blog['id']],
        own: true,
      })),
    );
    expect(shop['id'] === blog['id']).toBe(false);
    expect(
      await db.rows(
        `SELECT "projectId", (SELECT count(*)::int FROM "serviceAttachments"
                               WHERE "instanceId" = $1) AS "attached"
           FROM "serviceInstances" WHERE "id" = $1`,
        [fixture.shared],
      ),
    ).toEqual([{ projectId: null, attached: 0 }]);
    expect(
      await db.refused(`UPDATE "serviceAttachments" SET "instanceProjectId" = 0 WHERE "id" = $1`, [
        fixture.onShop,
      ]),
    ).toBe(true);
    const admin = await db.rows(
      `SELECT "attachmentId"::int AS "attachment", "envName", "carries"
         FROM "serviceEnvEntries" WHERE "attachmentId" IN ($1, $2, $3) AND "isDefault"
        ORDER BY "attachmentId", "carries"`,
      [fixture.onShop, fixture.onBlog, fixture.dragonfly],
    );
    expect(admin).toEqual([
      { attachment: fixture.onShop, envName: 'DB_ADMIN_PASSWORD', carries: 'adminPassword' },
      { attachment: fixture.onShop, envName: 'DB_ADMIN_USER', carries: 'adminUser' },
      {
        attachment: fixture.onBlog,
        envName: 'DB_ADMIN_PASSWORD',
        carries: 'adminPassword',
      },
      {
        attachment: fixture.onBlog,
        envName: `DB_ADMIN_USER_${fixture.onBlog}`,
        carries: 'adminUser',
      },
      {
        attachment: fixture.dragonfly,
        envName: 'REDIS_ADMIN_PASSWORD',
        carries: 'adminPassword',
      },
      { attachment: fixture.dragonfly, envName: 'REDIS_ADMIN_USER', carries: 'adminUser' },
    ]);
  },

  // Bug caught: a rollback that runs while a project's MySQL container is up (the older code would
  // never see or stop it), or that puts two projects' same-named databases on one shared server.
  beforeDown: async (db) => {
    const { id } = await instanceOf(db, fixture.onShop);
    await db.rows(`UPDATE "serviceInstances" SET "state" = 'running' WHERE "id" = $1`, [id]);
    const running = await errorOf(db.migrate('96-own-instances', 'down'));
    await db.rows(`UPDATE "serviceInstances" SET "state" = 'stopped' WHERE "id" = $1`, [id]);
    await db.rows(`UPDATE "serviceDatabases" SET "name" = 'shop96' WHERE "attachmentId" = $1`, [
      fixture.onBlog,
    ]);
    const clash = await errorOf(db.migrate('96-own-instances', 'down'));
    await db.rows(`UPDATE "serviceDatabases" SET "name" = 'blog96' WHERE "attachmentId" = $1`, [
      fixture.onBlog,
    ]);
    expect([running.startsWith('Cannot roll back migration 96: 1 MySQL instance'), clash]).toEqual([
      true,
      expect.stringContaining('two projects name "shop96" on MySQL 8.0.96'),
    ]);
  },

  // Bug caught: a rollback that leaves a MySQL attachment off its version's shared instance, a
  // per-project MySQL row behind, or an admin variable the older code cannot read.
  afterDown: async (db) => {
    // the typed secret the seed made goes, so the earlier steps' downs count only their own
    await db.rows(`DELETE FROM "secrets" WHERE "kind" = 'project' AND "projectId" = $1`, [
      fixture.blog,
    ]);
    const [shop, blog] = [
      await instanceOf(db, fixture.onShop),
      await instanceOf(db, fixture.onBlog),
    ];
    expect([
      shop['id'],
      blog['id'],
      shop['instanceProjectId'],
      shop['databases'],
      await db.count(
        `SELECT count(*)::int AS "n" FROM "serviceInstances"
          WHERE "service" = 'mysql' AND "projectId" IS NOT NULL`,
      ),
      await db.count(
        `SELECT count(*)::int AS "n" FROM "serviceEnvEntries"
          WHERE "carries" IN ('adminUser', 'adminPassword')`,
      ),
    ]).toEqual([fixture.shared, fixture.shared, 0, [fixture.shared], 0, 0]);
  },
};

export default step;
