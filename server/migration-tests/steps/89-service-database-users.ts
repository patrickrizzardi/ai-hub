import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 89 (a user and a sealed password per service database), over attachments from before
 * it: a per-project Postgres attachment with two databases, and a shared MySQL instance with one
 * project's attachment (one database) and another's with none. High tier (migration; these rows
 * decide which server user each database's credentials sign in as). The up only adds: the new
 * columns of serviceDatabases (projectId, userId, dbUser, secretId, secretKind) are filled from the
 * attachment, and serviceAttachments gains a unique key the new composite key points at. Nothing
 * that existed changes, which the chain's judgement of the up shows, so the step declares nothing
 * (a declaration the up does not need fails there).
 *
 * The plan for the server side (the migration cannot make users there): the first database keeps
 * the attachment's user and password; every other gets `hub_p<project>_d<id>` and no password, and
 * the next provisioning seals one, makes the user and moves the database to it
 * (modules/services/attachmentProvision.ts; tested in services-attachment-databases.test.ts).
 */

const fixture = {
  user: 0,
  project: 0,
  other: 0,
  instance: 0,
  shared: 0,
  attachment: 0,
  onShared: 0,
  empty: 0,
  secret: 0,
  first: 0,
  second: 0,
};

const NONCE = Buffer.alloc(12, 1);

const serviceSecret = async (q: Queries, projectId: number): Promise<number> =>
  q.id(
    `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
       "multiline", "projectId", "createdAt", "updatedAt")
     VALUES ($1, 'service', $2, $3, $4, 1, false, $5, now(), now())`,
    [fixture.user, `svc ${crypto.randomUUID()}`, Buffer.alloc(20, 2), NONCE, projectId],
  );

const newProject = async (q: Queries, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [fixture.user, name, `/workspaces/${crypto.randomUUID()}`],
  );

const attachment = async (
  q: Queries,
  { projectId, instanceId, service, version, shared }: Record<string, unknown>,
): Promise<{ id: number; secret: number }> => {
  const secret = await serviceSecret(q, Number(projectId));
  const id = await q.id(
    `INSERT INTO "serviceAttachments" ("userId", "projectId", "instanceId", "instanceProjectId",
       "service", "version", "dbUser", "secretId")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      fixture.user,
      projectId,
      instanceId,
      shared === true ? 0 : projectId,
      service,
      version,
      `hub_p${String(projectId)}`,
      secret,
    ],
  );
  return { id, secret };
};

// A database row as the hub writes it from migration 89 on.
const database = async (
  q: Queries,
  fields: {
    attachmentId: number;
    instanceId: number;
    name: string;
    position: number;
    projectId?: number;
  },
  user: (id: number) => string,
  secretId: number | null = null,
): Promise<string | null> => {
  const [next] = await q.rows(
    `SELECT nextval(pg_get_serial_sequence('"serviceDatabases"', 'id'))::int AS "id"`,
  );
  const id = Number(next?.['id']);
  return q.refusal(
    `INSERT INTO "serviceDatabases" ("id", "attachmentId", "instanceId", "name", "position",
       "projectId", "userId", "dbUser", "secretId")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      fields.attachmentId,
      fields.instanceId,
      fields.name,
      fields.position,
      fields.projectId ?? fixture.project,
      fixture.user,
      user(id),
      secretId,
    ],
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.project = await newProject(db, 'Shop');
    fixture.other = await newProject(db, 'Blog');
    fixture.instance = await db.id(
      `INSERT INTO "serviceInstances" ("service", "version", "projectId", "port", "state")
       VALUES ('postgres', '18', $1, 21089, 'running')`,
      [fixture.project],
    );
    fixture.shared = await db.id(
      `INSERT INTO "serviceInstances" ("service", "version", "port") VALUES ('mysql', '8.0.89', 21090)`,
    );
    const own = await attachment(db, {
      projectId: fixture.project,
      instanceId: fixture.instance,
      service: 'postgres',
      version: '18',
    });
    fixture.attachment = own.id;
    fixture.secret = own.secret;
    fixture.onShared = (
      await attachment(db, {
        projectId: fixture.project,
        instanceId: fixture.shared,
        service: 'mysql',
        version: '8.0.89',
        shared: true,
      })
    ).id;
    fixture.empty = (
      await attachment(db, {
        projectId: fixture.other,
        instanceId: fixture.shared,
        service: 'mysql',
        version: '8.0.89',
        shared: true,
      })
    ).id;
    // the second database first, so position, not id, decides which is the first
    fixture.second = await db.id(
      `INSERT INTO "serviceDatabases" ("attachmentId", "instanceId", "name", "position")
       VALUES ($1, $2, 'shop_reports', 1)`,
      [fixture.attachment, fixture.instance],
    );
    fixture.first = await db.id(
      `INSERT INTO "serviceDatabases" ("attachmentId", "instanceId", "name", "position")
       VALUES ($1, $2, 'shop', 0)`,
      [fixture.attachment, fixture.instance],
    );
    await db.id(
      `INSERT INTO "serviceDatabases" ("attachmentId", "instanceId", "name", "position")
       VALUES ($1, $2, 'shop_app', 0)`,
      [fixture.onShared, fixture.shared],
    );
  },

  // Bug caught: the first database (by position, not by id) not given the attachment's own user and
  // password, so its variables would change hands; another database given the attachment's user
  // (still sharing it) or a password the hub never sealed; the project and user not filled from
  // the attachment; a user named from anything but the row's own project and id (another
  // project's user among them); two databases on one server with one user; a row naming another
  // project than its attachment's; a password that is no secret, another project's secret, a
  // typed (not service) secret, or one secret on two databases.
  afterUp: async (db) => {
    const p = fixture.project;
    expect(
      await db.rows(
        `SELECT "id"::int AS "id", "dbUser", "secretId"::int AS "secretId",
                "projectId"::int AS "projectId", "userId"::int AS "userId"
           FROM "serviceDatabases" WHERE "attachmentId" = $1 ORDER BY "position"`,
        [fixture.attachment],
      ),
    ).toEqual([
      {
        id: fixture.first,
        dbUser: `hub_p${p}`,
        secretId: fixture.secret,
        projectId: p,
        userId: fixture.user,
      },
      {
        id: fixture.second,
        dbUser: `hub_p${p}_d${fixture.second}`,
        secretId: null,
        projectId: p,
        userId: fixture.user,
      },
    ]);
    const at = { attachmentId: fixture.attachment, instanceId: fixture.instance, position: 5 };
    await db.probe(async (q) => {
      expect([
        await database(q, { ...at, name: 'a' }, (id) => `hub_p${p}_d${id}`),
        await database(q, { ...at, name: 'b' }, () => 'shop'),
        await database(q, { ...at, name: 'c', position: 6 }, (id) => `hub_p${p}_d${id + 1}`),
        await database(q, { ...at, name: 'd', position: 7 }, () => `hub_p${p}`),
        await database(q, { ...at, name: 'e', position: 8 }, () => `hub_p${p}x`),
      ]).toEqual([
        null,
        'serviceDatabases_dbUser_check',
        'serviceDatabases_dbUser_check',
        'serviceDatabases_instance_dbUser_key',
        'serviceDatabases_dbUser_check',
      ]);
      const blog = {
        attachmentId: fixture.empty,
        instanceId: fixture.shared,
        projectId: fixture.other,
      };
      // another project's attachment on the shared server taking this project's user there, or
      // a row of it claiming this project
      expect([
        await database(q, { ...blog, name: 'blog', position: 0 }, () => `hub_p${p}`),
        await database(
          q,
          { ...blog, name: 'blog', position: 0, projectId: p },
          (id) => `hub_p${p}_d${id}`,
        ),
        await database(q, { ...blog, name: 'blog', position: 0 }, () => `hub_p${fixture.other}`),
      ]).toEqual(['serviceDatabases_dbUser_check', 'serviceDatabases_owner_fkey', null]);
      const othersSecret = await serviceSecret(q, fixture.other);
      const typed = await q.id(
        `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
           "multiline", "projectId", "envName", "createdAt", "updatedAt")
         VALUES ($1, 'project', $2, $3, $4, 1, false, $5, 'TYPED_89', now(), now())`,
        [fixture.user, `typed ${crypto.randomUUID()}`, Buffer.alloc(20, 2), NONCE, p],
      );
      const withSecret = async (
        name: string,
        position: number,
        secret: number,
      ): Promise<string | null> =>
        database(q, { ...at, name, position }, (id) => `hub_p${p}_d${id}`, secret);
      expect([
        await withSecret('f', 9, 999_999),
        await withSecret('g', 10, fixture.secret),
        await withSecret('h', 11, othersSecret),
        await withSecret('i', 12, typed),
      ]).toEqual([
        'serviceDatabases_secret_fkey',
        'serviceDatabases_secretId_key',
        'serviceDatabases_secret_fkey',
        'serviceDatabases_secret_fkey',
      ]);
    });
  },

  // Bug caught: a down that drops a database's own sealed password while its user may exist on the
  // server (the older code would hand that database to a user that cannot reach it), or that refuses
  // when no database has one yet (nothing was made on any server).
  beforeDown: async (db) => {
    await db.probe(async (q) => {
      const secret = await serviceSecret(q, fixture.project);
      await q.rows(`UPDATE "serviceDatabases" SET "secretId" = $1 WHERE "id" = $2`, [
        secret,
        fixture.second,
      ]);
      const refusal = await q.migrate('89-service-database-users', 'down').then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      expect(refusal).toStartWith(
        'Cannot roll back migration 89: 1 service database has its own user and password',
      );
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'serviceDatabases' AND "column_name" IN ('dbUser', 'secretId')`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "serviceDatabases" WHERE "attachmentId" = $1`,
        [fixture.attachment],
      ),
    ).toBe(2);
  },
};

export default step;
