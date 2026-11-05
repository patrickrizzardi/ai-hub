import { expect, onTestFinished, spyOn } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 75 (serviceAttachments, serviceDatabases, serviceEnvEntries, and the `service` secret
 * kind), over a user with a project, a project secret and a running instance from before it. High
 * tier (migration; these rows decide which database user a project's agents log in as, and which
 * databases a detach drops). Two existing checks are redefined (secrets' kind and scope,
 * secretEvents' kind), declared below; nothing that exists loses a row or a value.
 */

const fixture = { user: 0, project: 0, other: 0, instance: 0, shared: 0, secretBefore: 0 };

// what the down prints, caught from beforeDown to afterDown
let warned: Array<string> | null = null;

/*
 * Catches console.warn from here to the end of the chain's test that runs this migration's
 * beforeDown, down and afterDown (one test), and restores it when that test ends however it ends:
 * the down runs between two hooks, so no finally in a hook can enclose it, and a down that throws
 * would otherwise leave every later warning swallowed.
 */
const catchWarnings = (): void => {
  const lines: Array<string> = [];
  const spy = spyOn(console, 'warn').mockImplementation((...args: Array<unknown>) => {
    lines.push(String(args[0]));
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  warned = lines;
};

const NONCE = Buffer.alloc(12, 1);

const serviceSecret = async (
  q: Queries,
  projectId: number | null,
  userId = fixture.user,
): Promise<number> =>
  q.id(
    `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
       "multiline", "projectId", "createdAt", "updatedAt")
     VALUES ($1, 'service', $2, $3, $4, 1, false, $5, now(), now())`,
    [userId, `svc ${crypto.randomUUID()}`, Buffer.alloc(20, 2), NONCE, projectId],
  );

const newProject = async (q: Queries, userId: number, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [userId, name, `/workspaces/${crypto.randomUUID()}`],
  );

const attach = async (q: Queries, fields: Record<string, unknown>): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    projectId: fixture.project,
    instanceId: fixture.instance,
    instanceProjectId: fixture.project,
    service: 'postgres',
    version: '18',
    dbUser: `hub_p${fixture.project}`,
    ...fields,
  };
  if (!('secretId' in fields)) {
    row['secretId'] = await serviceSecret(q, Number(row['projectId']), Number(row['userId']));
  }
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "serviceAttachments" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const lastAttachment = async (q: Queries): Promise<number> =>
  q.count(`SELECT max("id")::int AS "n" FROM "serviceAttachments"`);

const database = async (
  q: Queries,
  [attachmentId, instanceId]: [number, number],
  name: string,
  position: number,
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "serviceDatabases" ("attachmentId", "instanceId", "name", "position")
     VALUES ($1, $2, $3, $4)`,
    [attachmentId, instanceId, name, position],
  );

const entry = async (
  q: Queries,
  attachmentId: number,
  fields: Record<string, unknown>,
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    attachmentId,
    projectId: fixture.project,
    envName: 'DB_HOST',
    carries: 'host',
    isDefault: true,
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "serviceEnvEntries" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

/*
 * Everything a project can have of the services, committed: its own instance with an attachment, a
 * database and a variable on it, and an attachment of the shared instance with a database and a
 * variable that carries it, each with its service secret. Answers the attachments' ids.
 */
const graphOf = async (
  q: Queries,
  { userId, projectId, port }: { userId: number; projectId: number; port: number },
): Promise<Array<number>> => {
  const own = await q.id(
    `INSERT INTO "serviceInstances" ("service", "version", "projectId", "port", "state")
     VALUES ('postgres', '18', $1, $2, 'running')`,
    [projectId, port],
  );
  const dbUser = `hub_p${projectId}`;
  expect(
    await attach(q, { userId, projectId, instanceId: own, instanceProjectId: projectId, dbUser }),
  ).toBeNull();
  const onOwn = await lastAttachment(q);
  expect(
    await attach(q, {
      userId,
      projectId,
      dbUser,
      service: 'mysql',
      instanceId: fixture.shared,
      instanceProjectId: 0,
      version: '9.7',
    }),
  ).toBeNull();
  const onShared = await lastAttachment(q);
  expect([
    await database(q, [onOwn, own], 'app', 0),
    await database(q, [onShared, fixture.shared], `app_p${projectId}`, 0),
  ]).toEqual([null, null]);
  const sharedDb = await q.count(
    `SELECT "id"::int AS "n" FROM "serviceDatabases" WHERE "attachmentId" = $1`,
    [onShared],
  );
  expect([
    await entry(q, onOwn, { projectId }),
    await entry(q, onShared, {
      projectId,
      envName: 'MY_URL',
      carries: 'url',
      databaseId: sharedDb,
    }),
  ]).toEqual([null, null]);
  return [onOwn, onShared];
};

// What of a graph (graphOf) is left after its project's delete committed, and the shared instance.
const leftOf = async (
  q: Queries,
  projectId: number,
  attachments: Array<number>,
): Promise<Array<number>> => [
  await q.count(`SELECT count(*)::int AS "n" FROM "serviceAttachments" WHERE "projectId" = $1`, [
    projectId,
  ]),
  await q.count(
    `SELECT count(*)::int AS "n" FROM "serviceDatabases" WHERE "attachmentId" = ANY($1)`,
    [attachments],
  ),
  await q.count(`SELECT count(*)::int AS "n" FROM "serviceEnvEntries" WHERE "projectId" = $1`, [
    projectId,
  ]),
  await q.count(
    `SELECT count(*)::int AS "n" FROM "secrets" WHERE "projectId" = $1 AND "kind" = 'service'`,
    [projectId],
  ),
  await q.count(`SELECT count(*)::int AS "n" FROM "serviceInstances" WHERE "projectId" = $1`, [
    projectId,
  ]),
  await q.count(`SELECT count(*)::int AS "n" FROM "serviceInstances" WHERE "id" = $1`, [
    fixture.shared,
  ]),
];

const step: Step = {
  declares: {
    constraints: {
      'secrets.secrets_kind_check': "widened to take 'service'",
      'secrets.secrets_scope_check': 'a service secret carries its project and no variable name',
      'secretEvents.secretEvents_kind_check': "widened to take 'service'",
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.project = await newProject(db, fixture.user, 'Shop');
    fixture.other = await newProject(db, fixture.user, 'Blog');
    fixture.secretBefore = await db.id(
      `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
         "multiline", "projectId", "envName", "createdAt", "updatedAt")
       VALUES ($1, 'project', 'Sentry', $2, $3, 1, false, $4, 'SENTRY_DSN', now(), now())`,
      [fixture.user, Buffer.alloc(20, 3), NONCE, fixture.project],
    );
    fixture.instance = await db.id(
      `INSERT INTO "serviceInstances" ("service", "version", "projectId", "port", "state")
       VALUES ('postgres', '18', $1, 21000, 'running')`,
      [fixture.project],
    );
    fixture.shared = await db.id(
      `INSERT INTO "serviceInstances" ("service", "version", "port") VALUES ('mysql', '9.7', 21001)`,
    );
  },

  // Bug caught: the project secret or the running instance from before changed; a service secret
  // with no project, or with a variable name; an attachment whose service or version is not its
  // instance's, a second one of one service and version in one project, a scope outside the two, a
  // user named from anything but the project id, two attachments on one password; two databases of
  // one name on one shared instance, or in one attachment; a database name with a capital or a
  // dash; a variable name used twice in one project across two attachments, one in lowercase, an
  // unknown value kind, a database entry with no database, or a host entry pointing at one; a
  // database entry pointing at another attachment's database; a variable of another project than
  // its attachment's, two defaults of one kind, a default with a label; an attachment of one
  // project on another's own instance (its detach would remove that instance and its data), a
  // password that is a typed secret or another project's, a version off the pattern; the deferred
  // keys not refusing at commit; a project's delete leaving any of it, its instance included.
  afterUp: async (db) => {
    expect(
      await db.one(`SELECT "kind", "envName" FROM "secrets" WHERE "id" = $1`, [
        fixture.secretBefore,
      ]),
    ).toEqual({ kind: 'project', envName: 'SENTRY_DSN' });
    expect(
      await db.one(`SELECT "state", "port" FROM "serviceInstances" WHERE "id" = $1`, [
        fixture.instance,
      ]),
    ).toEqual({ state: 'running', port: 21000 });
    await db.probe(async (q) => {
      expect([
        await q.refusal(
          `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
             "multiline", "createdAt", "updatedAt")
           VALUES ($1, 'service', 'no project', $2, $3, 1, false, now(), now())`,
          [fixture.user, Buffer.alloc(20, 2), NONCE],
        ),
        await q.refusal(
          `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
             "multiline", "projectId", "envName", "createdAt", "updatedAt")
           VALUES ($1, 'service', 'with a variable', $2, $3, 1, false, $4, 'DB_PASSWORD', now(), now())`,
          [fixture.user, Buffer.alloc(20, 2), NONCE, fixture.project],
        ),
      ]).toEqual(['secrets_scope_check', 'secrets_scope_check']);
    });
    await db.probe(async (q) => {
      // the two deferred keys are checked at commit; here at each statement, until the delete
      await q.rows(
        `SET CONSTRAINTS "serviceAttachments_secret_fkey", "serviceAttachments_instance_fkey" IMMEDIATE`,
      );
      expect(await attach(q, {})).toBeNull();
      const first = await lastAttachment(q);
      // each with one fault only: a shared-instance key (0) on a project's own instance, the round-1
      // mismatch in its other form; a password key that names the project kind, at a project secret
      // of the same project that the key would otherwise match
      const typed = await q.id(
        `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
           "multiline", "projectId", "envName", "createdAt", "updatedAt")
         VALUES ($1, 'project', 'Typed', $2, $3, 1, false, $4, 'TYPED_X', now(), now())`,
        [fixture.user, Buffer.alloc(20, 3), NONCE, fixture.other],
      );
      expect([
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          instanceProjectId: 0,
        }),
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          service: 'mysql',
          instanceId: fixture.shared,
          instanceProjectId: 0,
          version: '9.7',
          secretId: typed,
          secretKind: 'project',
        }),
      ]).toEqual(['serviceAttachments_instance_fkey', 'serviceAttachments_secretKind_check']);
      expect([
        await attach(q, { version: '17' }),
        await attach(q, {
          service: 'mysql',
          instanceId: fixture.shared,
          instanceProjectId: 0,
          version: '9.7',
        }),
        await attach(q, {}),
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          instanceProjectId: 0,
          scope: 'x',
        }),
        await attach(q, { projectId: fixture.other, dbUser: 'shop', instanceProjectId: 0 }),
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          instanceProjectId: 0,
          secretId: await q.count(
            `SELECT "secretId"::int AS "n" FROM "serviceAttachments" WHERE "id" = $1`,
            [first],
          ),
        }),
      ]).toEqual([
        'serviceAttachments_instance_fkey',
        null,
        'serviceAttachments_project_service_version_key',
        'serviceAttachments_scope_check',
        'serviceAttachments_dbUser_check',
        'serviceAttachments_secretId_key',
      ]);
      // another project's attachment on this project's own instance (a detach would remove it),
      // a password that is not a service secret of the same project, a version off the pattern
      expect([
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          instanceProjectId: fixture.project,
        }),
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          instanceId: fixture.instance,
          instanceProjectId: fixture.other,
        }),
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          service: 'mysql',
          instanceId: fixture.shared,
          instanceProjectId: 0,
          version: '9.7',
          secretId: fixture.secretBefore,
        }),
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          service: 'mysql',
          instanceId: fixture.shared,
          instanceProjectId: 0,
          version: '9.7',
          secretId: await serviceSecret(q, fixture.project),
        }),
        await attach(q, { version: 'not a version!' }),
      ]).toEqual([
        'serviceAttachments_instanceProject_check',
        'serviceAttachments_instance_fkey',
        'serviceAttachments_secret_fkey',
        'serviceAttachments_secret_fkey',
        'serviceAttachments_version_check',
      ]);
      // a failure stored without its kind, a kind with no failure, or a kind outside the two (the
      // client could not tell a password that will never open from a provision the next launch
      // tries again)
      const setFailure = async (sets: string): Promise<string | null> =>
        q.refusal(`UPDATE "serviceAttachments" SET ${sets} WHERE "id" = $1`, [first]);
      expect([
        await setFailure(`"failure" = 'refused'`),
        await setFailure(`"failureKind" = 'provision'`),
        await setFailure(`"failure" = 'refused', "failureKind" = 'other'`),
        await setFailure(`"failure" = 'refused', "failureKind" = 'password'`),
        await setFailure(`"failure" = NULL, "failureKind" = NULL`),
      ]).toEqual([
        'serviceAttachments_failureKind_check',
        'serviceAttachments_failureKind_check',
        'serviceAttachments_failureKind_check',
        null,
        null,
      ]);
      const sharedOne = await lastAttachment(q);
      expect(
        await attach(q, {
          projectId: fixture.other,
          dbUser: `hub_p${fixture.other}`,
          service: 'mysql',
          instanceId: fixture.shared,
          instanceProjectId: 0,
          version: '9.7',
        }),
      ).toBeNull();
      const sharedTwo = await lastAttachment(q);
      expect([
        await database(q, [first, fixture.instance], 'shop', 0),
        await database(q, [sharedOne, fixture.shared], 'shop', 0),
        await database(q, [sharedTwo, fixture.shared], 'shop', 0),
        await database(q, [first, fixture.instance], 'shop', 1),
        await database(q, [first, fixture.instance], 'shop_test', 0),
        await database(q, [first, fixture.instance], 'Shop-Test', 1),
        await database(q, [first, fixture.shared], 'elsewhere', 2),
      ]).toEqual([
        null,
        null,
        'serviceDatabases_instance_name_key',
        'serviceDatabases_attachment_name_key',
        'serviceDatabases_attachment_position_key',
        'serviceDatabases_name_check',
        'serviceDatabases_attachment_fkey',
      ]);
      const ownDb = await q.count(
        `SELECT "id"::int AS "n" FROM "serviceDatabases" WHERE "attachmentId" = $1`,
        [first],
      );
      const otherDb = await q.count(
        `SELECT "id"::int AS "n" FROM "serviceDatabases" WHERE "attachmentId" = $1`,
        [sharedOne],
      );
      expect([
        await entry(q, first, {}),
        await entry(q, first, { carries: 'database', envName: 'DB_NAME', databaseId: ownDb }),
        await entry(q, sharedOne, { envName: 'DB_HOST' }),
        await entry(q, first, { envName: 'db_port', carries: 'port' }),
        await entry(q, first, { envName: 'X', carries: 'socket' }),
        await entry(q, first, { envName: 'Y', carries: 'database' }),
        await entry(q, first, { envName: 'Z', carries: 'host', databaseId: ownDb }),
        await entry(q, first, { envName: 'W', carries: 'url', databaseId: otherDb }),
        await entry(q, first, { envName: 'V', carries: 'url', label: '  ', isDefault: false }),
        await entry(q, first, { envName: 'U', carries: 'port', projectId: fixture.other }),
        await entry(q, first, { envName: 'T', carries: 'host' }),
        await entry(q, first, { envName: 'S', carries: 'port', label: 'A label' }),
        await entry(q, first, { envName: 'R', carries: 'host', isDefault: false, label: 'Extra' }),
      ]).toEqual([
        null,
        null,
        'serviceEnvEntries_project_envName_key',
        'serviceEnvEntries_envName_check',
        'serviceEnvEntries_carries_check',
        'serviceEnvEntries_database_check',
        'serviceEnvEntries_database_check',
        'serviceEnvEntries_database_fkey',
        'serviceEnvEntries_label_check',
        'serviceEnvEntries_attachment_fkey',
        'serviceEnvEntries_default_carries_key',
        'serviceEnvEntries_default_label_check',
        null,
      ]);
      // an attachment's password cannot be deleted from under it, nor its instance
      expect(
        await q.refusal(
          `DELETE FROM "secrets" WHERE "id" = (
           SELECT "secretId" FROM "serviceAttachments" WHERE "id" = $1)`,
          [first],
        ),
      ).toBe('serviceAttachments_secret_fkey');
      expect(
        await q.refusal(`DELETE FROM "serviceInstances" WHERE "id" = $1`, [fixture.shared]),
      ).toBe('serviceAttachments_instance_fkey');
      await q.rows(
        `SET CONSTRAINTS "serviceAttachments_secret_fkey", "serviceAttachments_instance_fkey" DEFERRED`,
      );
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(
          `SELECT ((SELECT count(*) FROM "serviceAttachments" WHERE "projectId" = $1)
                 + (SELECT count(*) FROM "serviceEnvEntries" WHERE "projectId" = $1)
                 + (SELECT count(*) FROM "serviceDatabases" WHERE "attachmentId" = $2)
                 + (SELECT count(*) FROM "serviceInstances" WHERE "projectId" = $1)
                 + (SELECT count(*) FROM "secrets" WHERE "projectId" = $1))::int AS "n"`,
          [fixture.project, first],
        ),
      ).toBe(0);
    });
    // the deferred keys exist for a project's delete, which cascades to the attachments, their
    // secrets and the project's own instance as separate steps: proven at a real commit, for the
    // project's delete and for its owner's, which reaches the project through projects' own key
    const doomed = await newProject(db, fixture.user, 'Doomed');
    const doomedGraph = await graphOf(db, { userId: fixture.user, projectId: doomed, port: 21010 });
    await db.rows(`DELETE FROM "projects" WHERE "id" = $1`, [doomed]);
    const leaving = await newUser(db, 'leaving');
    const theirs = await newProject(db, leaving, 'Theirs');
    const theirGraph = await graphOf(db, { userId: leaving, projectId: theirs, port: 21011 });
    await db.rows(`DELETE FROM "users" WHERE "id" = $1`, [leaving]);
    expect([await leftOf(db, doomed, doomedGraph), await leftOf(db, theirs, theirGraph)]).toEqual([
      [0, 0, 0, 0, 0, 1],
      [0, 0, 0, 0, 0, 1],
    ]);
    // a row for the down to refuse over
    expect(await attach(db, {})).toBeNull();
    // the deferred keys as production runs them, at commit: its password's delete and its
    // instance's are each refused when their transaction commits
    const kept = await db.one(
      `SELECT "secretId", "instanceId" FROM "serviceAttachments" WHERE "projectId" = $1`,
      [fixture.project],
    );
    expect([
      await db.refusal(`DELETE FROM "secrets" WHERE "id" = $1`, [kept['secretId']]),
      await db.refusal(`DELETE FROM "serviceInstances" WHERE "id" = $1`, [kept['instanceId']]),
    ]).toEqual(['serviceAttachments_secret_fkey', 'serviceAttachments_instance_fkey']);
  },

  // Bug caught: a down that drops an attachment, and with it the only copy of its password while
  // its user and databases stay on the server, instead of refusing with how many; a down that
  // narrows the kind check over a change log line of kind 'service' and fails half-way.
  beforeDown: async (db) => {
    const live = await db.count(`SELECT count(*)::int AS "n" FROM "serviceAttachments"`);
    expect(live).toBeGreaterThan(0);
    const refusal = await db.migrate('75-service-attachments', 'down').then(
      () => null,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(refusal).toStartWith(`Cannot roll back migration 75: ${live} service attachment`);
    const secrets = await db.rows(`DELETE FROM "serviceAttachments" RETURNING "secretId"`);
    // with the project secret seeded here, which migration 69's down counts
    await db.rows(`DELETE FROM "secrets" WHERE "id" = ANY($1)`, [
      [...secrets.map((row) => row['secretId']), fixture.secretBefore],
    ]);
    await db.rows(
      `INSERT INTO "secretEvents" ("userId", "secretId", "kind", "action", "name")
       VALUES ($1, 1, 'service', 'deleted', 'gone')`,
      [fixture.user],
    );
    catchWarnings();
  },

  // Bug caught: a rollback that leaves a table behind, keeps a change log line of the kind the older
  // code cannot read, or leaves the kind checks wide; one that deletes change log lines without
  // saying how many.
  afterDown: async (db) => {
    const printed = warned ?? [];
    warned = null;
    expect(printed).toEqual([
      "Migration 75 down: if this rollback commits, 1 change log line of kind 'service' is gone.",
    ]);
    expect(
      await db.rows(
        `SELECT to_regclass('"serviceAttachments"') AS "a", to_regclass('"serviceDatabases"') AS "b",
                to_regclass('"serviceEnvEntries"') AS "c"`,
      ),
    ).toEqual([{ a: null, b: null, c: null }]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "secretEvents" WHERE "kind" = 'service'`),
    ).toBe(0);
    expect(
      await db.refusal(
        `INSERT INTO "secrets" ("userId", "kind", "name", "ciphertext", "nonce", "keyVersion",
           "multiline", "projectId", "createdAt", "updatedAt")
         VALUES ($1, 'service', 'after the down', $2, $3, 1, false, $4, now(), now())`,
        [fixture.user, Buffer.alloc(20, 2), NONCE, fixture.other],
      ),
    ).toBe('secrets_kind_check');
  },
};

export default step;
