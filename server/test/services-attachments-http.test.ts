import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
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

beforeAll(async () => {
  fake = await startFakeDaemon();
  Bun.env['SERVICES_SOCKET'] = fake.socket;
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
    expect(edited.json.env.map((row: { envName: string }) => row.envName)).toContain('PGHOST');
    expect(
      (await h.api(other, 'GET', `/api/v1/projects/${project}/service-attachments`)).status,
    ).toBe(404);
    expect(
      (await h.api(other, 'DELETE', `/api/v1/service-attachments/${made.json.id}`)).status,
    ).toBe(404);
  });
});

describe('the variables on the Secrets page', () => {
  // Medium tier. Bug caught: a service variable missing from the project's variables, one offered as
  // a typed secret to edit, or the generated password's secret listed among the typed ones.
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
        variables: ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'DATABASE_URL'],
        instanceRemoved: true,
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
