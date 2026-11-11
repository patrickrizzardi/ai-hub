import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { setEnv } from './envVars';
import { createFakeServers } from './fakeServiceServers';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * The attachment routes (transport/http/services.ts, /projects/:id/service-attachments,
 * /service-attachments/:id, /secrets/service-variables) and a project's delete through the real
 * HTTP layer and database, the real daemon client over a fake Engine API, and the catalog's
 * definitions with their servers faked at the wire (fakeServiceServers.ts). Medium tier: one flow
 * per route group, the codes a dialog keys on, the pushes, and another user's 404.
 */

let h: Harness;
let fake: FakeDaemon;
let owner: number;
let other: number;
let socket: SocketClient;
let restoreEnv = (): void => undefined;

beforeAll(async () => {
  fake = await startFakeDaemon();
  restoreEnv = setEnv({ SERVICES_SOCKET: fake.socket });
  h = await startHarness();
  const { useServiceCatalog } = await import('../modules/services/services');
  useServiceCatalog(createFakeServers().registry);
  owner = await h.newUser();
  other = await h.newUser();
  socket = h.connect(owner);
  await socket.opened;
  for (const service of ['postgres', 'dragonfly']) {
    await h.api(owner, 'PATCH', `/api/v1/services/${service}`, { enabled: true });
  }
});

afterAll(async () => {
  await socket.close();
  const { serviceInstances } = await import('../modules/services/services');
  serviceInstances().close();
  await h.stop();
  await fake.stop();
  restoreEnv();
});

describe('attaching through the routes', () => {
  // Medium tier. Bug caught: a preview or an attach answering less than its shape, a refusal with no
  // code or field for the dialog, the owner's clients never told, another user reading a project's
  // attachments, an edit answering the old row.
  test('preview, attach, refuse, list, edit, and another user is not let in', async () => {
    const project = await h.newProject(owner, 'Storefront');
    const preview = await h.api(
      owner,
      'POST',
      `/api/v1/projects/${project}/service-attachments/preview`,
      {
        service: 'postgres',
      },
    );
    expect(preview.status).toBe(200);
    expect(
      preview.json.env.map((row: { envName: string; preview: string | null }) => [
        row.envName,
        row.preview,
      ]),
    ).toEqual([
      ['DB_HOST', '127.0.0.1'],
      ['DB_PORT', '5432'],
      ['DB_USER', `hub_p${project}`],
      ['DB_PASSWORD', null],
      ['DB_NAME', 'storefront'],
      ['DATABASE_URL', `postgres://hub_p${project}:••••@127.0.0.1:5432/storefront`],
      ['DB_ADMIN_USER', 'postgres'],
      ['DB_ADMIN_PASSWORD', null],
    ]);
    const made = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'postgres',
    });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({
      service: 'postgres',
      user: `hub_p${project}`,
      databases: ['storefront'],
    });
    const pushed = await socket.next(
      (m) => m.type === 'rowUpdated' && m.kind === 'serviceAttachment',
    );
    expect(pushed.row.id).toBe(made.json.id);
    const twice = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'postgres',
    });
    expect([twice.status, twice.json.code]).toEqual([409, 'alreadyAttached']);
    const reserved = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'dragonfly',
      env: { url: 'HTTPS_PROXY' },
    });
    expect([reserved.status, reserved.json.code, reserved.json.issues]).toEqual([
      400,
      'envNameReserved',
      [
        {
          path: 'env.url',
          message:
            'HTTPS_PROXY is reserved: the sandbox uses it to reach the internet. Pick another name.',
        },
      ],
    ]);
    const listed = await h.api(owner, 'GET', `/api/v1/projects/${project}/service-attachments`);
    expect(listed.json.map((row: { id: number }) => row.id)).toEqual([made.json.id]);
    const host = made.json.env.find((row: { envName: string }) => row.envName === 'DB_HOST');
    const edited = await h.api(owner, 'PATCH', `/api/v1/service-attachments/${made.json.id}`, {
      rename: [{ id: host.id, envName: 'PGHOST' }],
      add: [{ envName: 'TEST_DATABASE_URL', carries: 'url', label: 'Test database' }],
    });
    expect(edited.status).toBe(200);
    expect(edited.json.env.map((row: { envName: string }) => row.envName)).toEqual([
      'PGHOST',
      'DB_PORT',
      'DB_USER',
      'DB_PASSWORD',
      'DB_NAME',
      'DATABASE_URL',
      'DB_ADMIN_USER',
      'DB_ADMIN_PASSWORD',
      'TEST_DATABASE_URL',
    ]);
    expect(
      (await h.api(other, 'GET', `/api/v1/projects/${project}/service-attachments`)).status,
    ).toBe(404);
    expect(
      (await h.api(other, 'DELETE', `/api/v1/service-attachments/${made.json.id}`)).status,
    ).toBe(404);
  });
});

describe('an attach whose service does not start', () => {
  // Medium tier (the two error states the attach dialog shows apart). Bug caught: the refusal of a
  // first attach whose instance fails to start losing the container's last log lines from its body
  // once the attach removes the instance it made, so the dialog has nothing to show; that instance
  // left behind; the body not saying whether the instance is still there, so the dialog points the
  // owner at a Settings row that is gone, or hides the one that is (the project's own instance a
  // crash left with no attachment, which stays failed).
  test.each([
    ['its first, which goes with it', 'postgres', false],
    ['one a crash left, which stays', 'mysql', true],
  ] as const)('on an instance that is %s', async (_case, service, kept) => {
    const project = await h.newProject(owner, `Cold Start ${service}`);
    if (kept) {
      await h.api(owner, 'PATCH', `/api/v1/services/${service}`, { enabled: true });
      const { serviceInstances } = await import('../modules/services/services');
      await serviceInstances().findOrCreate({ service, version: '9.7', projectId: project });
    }
    fake.behaviour.health = 'unhealthy';
    fake.behaviour.logs = ['FATAL: data directory has wrong ownership'];
    try {
      const made = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
        service,
        databases: ['cold'],
      });
      expect([made.status, made.json.code, made.json.reasons, made.json.instanceKept]).toEqual([
        409,
        'startFailed',
        ['FATAL: data directory has wrong ownership'],
        kept,
      ]);
      expect(made.json.error).toEndWith('Nothing was attached.');
    } finally {
      fake.behaviour.health = 'healthy';
      fake.behaviour.logs = [];
    }
    const instances = await h.api(owner, 'GET', '/api/v1/service-instances');
    expect(
      instances.json.filter(
        (row: { service: string; projectId: number }) =>
          row.service === service && row.projectId === project,
      ).length,
    ).toBe(kept ? 1 : 0);
  });
});

describe('the variables on the Secrets page', () => {
  // Medium tier. Bug caught: a service variable missing from the project's variables, one offered as
  // a typed secret to edit, the generated password's secret listed among the typed ones, or a typed
  // secret taking a service variable's name by a save or by an import.
  test('lists service variables apart and never the service secret', async () => {
    const project = await h.newProject(owner, 'Notes');
    const made = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'dragonfly',
    });
    expect(made.status).toBe(201);
    const variables = await h.api(
      owner,
      'GET',
      `/api/v1/secrets/service-variables?projectId=${project}`,
    );
    expect(
      variables.json.map((row: { source: string; envName: string; isDefault: boolean }) => [
        row.source,
        row.envName,
        row.isDefault,
      ]),
    ).toEqual([
      ['service', 'REDIS_URL', true],
      ['service', 'REDIS_HOST', true],
      ['service', 'REDIS_PORT', true],
      ['service', 'REDIS_ADMIN_USER', true],
      ['service', 'REDIS_ADMIN_PASSWORD', true],
    ]);
    const typed = await h.api(owner, 'GET', `/api/v1/secrets?projectId=${project}`);
    expect(typed.json).toEqual([]);
    const taken = await h.api(owner, 'POST', '/api/v1/secrets', {
      kind: 'project',
      projectId: project,
      envName: 'REDIS_URL',
      name: 'Redis',
      value: 'redis://x',
    });
    expect(taken.status).toBe(409);
    // and by import: the item is refused, the rest of the import goes on
    const imported = await h.api(owner, 'POST', '/api/v1/secrets/import', {
      projectId: project,
      items: [
        { envName: 'REDIS_HOST', value: 'x', name: 'Redis host', policy: 'create' },
        { envName: 'NOTES_KEY', value: 'n-123', name: 'Notes key', policy: 'create' },
      ],
    });
    expect(
      imported.json.results.map((row: { envName: string; status: string; reason?: string }) => [
        row.envName,
        row.status,
        row.reason ?? null,
      ]),
    ).toEqual([
      [
        'REDIS_HOST',
        'rejected',
        "A service attachment's variable has this name; rename it on the project's Credentials tab, or pick another name",
      ],
      ['NOTES_KEY', 'created', null],
    ]);
  });

  // High tier (the generated password stays the attachment's). Bug caught: the typed-secret routes
  // renaming, replacing or deleting a service secret by its id, leaving an attachment whose user
  // logs in with a password the hub no longer holds.
  test("refuses the typed-secret routes on an attachment's password", async () => {
    const project = await h.newProject(owner, 'Ledgers');
    const made = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'dragonfly',
    });
    expect(made.status).toBe(201);
    const { default: Secret } = await import('../database/models/Secret');
    const secret = await Secret.findOne({ where: { projectId: project, kind: 'service' } });
    const id = secret?.id ?? 0;
    const renamed = await h.api(owner, 'PATCH', `/api/v1/secrets/${id}`, { name: 'Mine now' });
    const replaced = await h.api(owner, 'PATCH', `/api/v1/secrets/${id}`, { value: 'v-12345678' });
    const deleted = await h.api(owner, 'DELETE', `/api/v1/secrets/${id}`);
    expect([renamed.status, renamed.json.error, replaced.status, deleted.status]).toEqual([
      400,
      "A service's password is made by the hub and belongs to its attachment: it cannot be renamed, replaced or deleted here. Remove the attachment on the project's Credentials tab instead.",
      400,
      409,
    ]);
    expect(deleted.json.error).toContain('logs in with it. Remove the attachment instead.');
    expect((await Secret.findByPk(id))?.name).toBe(secret?.name);
  });
});

describe('removing', () => {
  // Medium tier. Bug caught: a removal answering without what it dropped, its clients never told, or
  // a project's delete that leaves its attachments, their instance or their container behind.
  test('detach answers what went, and a project delete takes its attachments with it', async () => {
    const project = await h.newProject(owner, 'Ledger');
    const made = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'postgres',
    });
    const gone = await h.api(owner, 'DELETE', `/api/v1/service-attachments/${made.json.id}`);
    expect([gone.status, gone.json]).toEqual([
      200,
      {
        id: made.json.id,
        projectId: project,
        databases: ['ledger'],
        user: `hub_p${project}`,
        variables: [
          'DB_HOST',
          'DB_PORT',
          'DB_USER',
          'DB_PASSWORD',
          'DB_NAME',
          'DATABASE_URL',
          'DB_ADMIN_USER',
          'DB_ADMIN_PASSWORD',
        ],
      },
    ]);
    await socket.next((m) => m.type === 'rowUpdated' && m.kind === 'serviceAttachmentRemoved');
    const again = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'dragonfly',
    });
    const dragonflies = (): number =>
      [...fake.containers.values()].filter(({ name }) => name.startsWith('hub-svc-dragonfly-'))
        .length;
    const before = dragonflies();
    expect((await h.api(owner, 'DELETE', `/api/v1/projects/${project}`)).status).toBe(204);
    const instances = await h.api(owner, 'GET', '/api/v1/service-instances');
    expect(
      instances.json.filter((row: { id: number }) => row.id === again.json.instance.id),
    ).toEqual([]);
    expect(dragonflies()).toBe(before - 1);
  });
});

describe('the admin variables', () => {
  /*
   * High tier (credentials handed to an agent). Bug caught: a launch of an attached project missing
   * DB_ADMIN_USER or DB_ADMIN_PASSWORD, or carrying a password other than the one its own instance's
   * container was made with; the admin password left out of the launch's redactor, so a transcript
   * or a log keeps it; the admin password in any answer of the routes (an attachment, the list, a
   * preview, the Secrets page's variables, the instances); a wipe, which makes a new container and
   * password, leaving the next launch the old one.
   */
  test("a launch carries its own instance's admin, redacted, and no route answers it", async () => {
    const { serviceRuntime } = await import('../modules/services/services');
    const { default: ServiceInstance } = await import('../database/models/ServiceInstance');
    const { containerName } = await import('../modules/services/containers');
    const { createRedactor } = await import('../modules/secrets/redact');
    await h.api(owner, 'PATCH', '/api/v1/services/mysql', { enabled: true });
    const project = await h.newProject(owner, 'Reporting');
    const made = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'mysql',
      databases: ['reporting'],
    });
    expect(made.status).toBe(201);
    const instanceId: number = made.json.instance.id;
    // the root password the instance's container was made with, as the daemon holds it
    const rootPassword = async (): Promise<string> => {
      const row = await ServiceInstance.findByPk(instanceId);
      const container = fake.containers.get(row === null ? '' : containerName(row));
      return (
        container?.env
          .find((entry) => entry.startsWith('MYSQL_ROOT_PASSWORD='))
          ?.slice('MYSQL_ROOT_PASSWORD='.length) ?? ''
      );
    };
    const before = await rootPassword();
    const launch = await serviceRuntime().projectRuntimeEnv(project, {
      consumer: 'hub',
      sessionId: null,
    });
    launch.release();
    const redact = createRedactor(launch.secretsForRedaction).text;
    const answers = await Promise.all([
      h.api(owner, 'GET', `/api/v1/projects/${project}/service-attachments`),
      h.api(owner, 'GET', '/api/v1/service-attachments'),
      h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments/preview`, {
        service: 'mysql',
      }),
      h.api(owner, 'GET', `/api/v1/secrets/service-variables?projectId=${project}`),
      h.api(owner, 'GET', '/api/v1/service-instances'),
    ]);
    expect([
      before.length > 0,
      launch.env['DB_ADMIN_USER'],
      launch.env['DB_ADMIN_PASSWORD'] === before,
      redact(`root signs in with ${before}`).includes(before),
      [made.json, ...answers.map(({ json }) => json)].some((json) =>
        JSON.stringify(json).includes(before),
      ),
    ]).toEqual([true, 'root', true, false, false]);
    const wiped = await h.api(owner, 'POST', `/api/v1/service-instances/${instanceId}/wipe`);
    expect(wiped.status).toBe(202);
    await socket.next(
      (m) =>
        m.type === 'rowUpdated' &&
        m.kind === 'serviceInstance' &&
        m.row.id === instanceId &&
        m.row.wipedAt !== null,
    );
    const next = await serviceRuntime().projectRuntimeEnv(project, {
      consumer: 'hub',
      sessionId: null,
    });
    next.release();
    const after = await rootPassword();
    expect([after === before, next.env['DB_ADMIN_PASSWORD'] === after]).toEqual([false, true]);
  });
});
