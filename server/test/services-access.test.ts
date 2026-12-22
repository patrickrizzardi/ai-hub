import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createFakeServers } from './fakeServiceServers';
import type { FakeServers } from './fakeServiceServers';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * The instance routes (transport/http/services.ts, /service-instances) through the real HTTP layer,
 * a real database, the real daemon client against a fake Engine API on a unix socket
 * (fakeDaemon.ts), and the catalog's definitions with their servers faked at the wire
 * (fakeServiceServers.ts). Medium tier for the start, stop and wipe flow; High tier for who sees
 * and acts on an instance (modules/services/instanceAccess.ts): the rule once, then one
 * cross-account refusal per action, and the pushes. Each test attaches its own MySQL version, so
 * tests that run side by side never meet on one instance row.
 */

let h: Harness;
let fake: FakeDaemon;
let owner: number;
let other: number;
let watcher: SocketClient;
let ownerSocket: SocketClient;
let servers: FakeServers;
const opened: Array<() => unknown> = [];

beforeAll(async () => {
  fake = await startFakeDaemon();
  opened.push(() => fake.stop());
  Bun.env['SERVICES_SOCKET'] = fake.socket;
  h = await startHarness();
  opened.push(() => h.stop());
  servers = createFakeServers();
  const { useServiceCatalog, serviceInstances } = await import('../modules/services/services');
  useServiceCatalog(servers.registry);
  opened.push(() => {
    serviceInstances().close();
  });
  owner = await h.newUser();
  other = await h.newUser();
  watcher = h.connect(other);
  opened.push(() => watcher.close());
  ownerSocket = h.connect(owner);
  opened.push(() => ownerSocket.close());
  await Promise.all([watcher.opened, ownerSocket.opened]);
  await h.api(owner, 'PATCH', '/api/v1/services/postgres', { enabled: true });
  await h.api(owner, 'PATCH', '/api/v1/services/mysql', {
    enabled: true,
    allowedVersions: ['9.7', '8.4', '8.0', '5.7', '9.6', '8.1', '8.2'],
  });
});

afterAll(async () => {
  for (const close of opened.toReversed()) await close();
});

// Attaches a service to a new project of `userId` through the route; answers the attachment.
const attachTo = async (
  userId: number,
  name: string,
  body: Record<string, unknown>,
): Promise<{
  id: number;
  projectId: number;
  user: string;
  instance: { id: number; port: number };
}> => {
  const project = await h.newProject(userId, name);
  const made = await h.api(userId, 'POST', `/api/v1/projects/${project}/service-attachments`, body);
  expect(made.status).toBe(201);
  return made.json;
};

const listed = async (userId: number): Promise<Array<number>> =>
  (await h.api(userId, 'GET', '/api/v1/service-instances')).json.map(
    (row: { id: number }) => row.id,
  );

describe('the service instances', () => {
  // Medium tier. Bug caught: a start that blocks the request on the health check or answers
  // something other than the row it began; the end of a start never pushed; a start, stop or wipe
  // that is not safe twice; a wipe under a lease not refused 409, or refused after removing
  // something; the daemon refusing a call answered 500 "Something went wrong" instead of 409 with
  // what it said; an unknown instance not 404.
  test('Medium: start, stop and wipe answer at once, and the end arrives as a push', async () => {
    const { serviceInstances } = await import('../modules/services/services');
    const attached = await attachTo(owner, 'Shop', {
      service: 'mysql',
      version: '8.0',
      databases: ['shop'],
    });
    const made = attached.instance;
    expect(await listed(owner)).toEqual([made.id]);
    await serviceInstances().stop(made.id).done;
    // only what arrives from here on
    const mark = ownerSocket.received.length;
    const fresh = (m: unknown): boolean => ownerSocket.received.indexOf(m) >= mark;
    const started = await h.api(owner, 'POST', `/api/v1/service-instances/${made.id}/start`);
    expect([started.status, started.json.state]).toEqual([202, 'starting']);
    const running = await ownerSocket.next(
      (m) =>
        fresh(m) &&
        m.type === 'rowUpdated' &&
        m.kind === 'serviceInstance' &&
        m.row.id === made.id &&
        m.row.state === 'running' &&
        m.row.startedAt !== null,
    );
    expect(running.row).toMatchObject({ id: made.id, port: made.port, failure: null });
    const again = await h.api(owner, 'POST', `/api/v1/service-instances/${made.id}/start`);
    expect([again.status, again.json.state]).toEqual([202, 'running']);
    const lease = serviceInstances().acquireLease(made.id, 'session-x');
    expect((await h.api(owner, 'POST', `/api/v1/service-instances/${made.id}/wipe`)).status).toBe(
      409,
    );
    lease.release();
    // this instance's container only: the other tests run beside this one
    const { containerName } = await import('../modules/services/containers');
    const row = await (
      await import('../database/models/ServiceInstance')
    ).default.findByPk(made.id);
    const container = row === null ? '' : containerName(row);
    fake.behaviour.fail = {
      path: new RegExp(`/containers/${container}/json$`),
      status: 500,
      message: 'the daemon broke',
    };
    const refused = await h.api(owner, 'POST', `/api/v1/service-instances/${made.id}/start`);
    fake.behaviour.fail = null;
    expect([refused.status, refused.json.error]).toEqual([
      409,
      `GET /containers/${container}/json: the daemon broke`,
    ]);
    const stopping = await h.api(owner, 'POST', `/api/v1/service-instances/${made.id}/stop`);
    expect([stopping.status, stopping.json.state]).toEqual([202, 'stopping']);
    await ownerSocket.next(
      (m) =>
        fresh(m) &&
        m.type === 'rowUpdated' &&
        m.kind === 'serviceInstance' &&
        m.row.id === made.id &&
        m.row.state === 'stopped',
    );
    const wiped = await h.api(owner, 'POST', `/api/v1/service-instances/${made.id}/wipe`);
    expect([wiped.status, wiped.json.state]).toEqual([202, 'stopped']);
    // the removal ends by recording the wipe on the row, which is pushed: wait on that push
    await ownerSocket.next(
      (m) =>
        fresh(m) && m.kind === 'serviceInstance' && m.row.id === made.id && m.row.wipedAt !== null,
    );
    expect([...fake.containers.keys()].includes(container)).toBe(false);
    expect((await h.api(owner, 'POST', '/api/v1/service-instances/999999/start')).status).toBe(404);
  });
});

describe('who sees and acts on an instance', () => {
  // High tier (authz: the rule, once). Bug caught: two accounts' MySQL attachments of one version
  // put on one instance (one account's databases on a server the other's admin variables reach); an
  // account listing an instance of another account's project, or a retired shared instance (no
  // project) listed to anyone; an account not listing its own MySQL instance.
  test('High: authorization, an account sees the instances of its own projects, and no other', async () => {
    const { default: ServiceInstance } = await import('../database/models/ServiceInstance');
    const pg = await attachTo(owner, 'Ledger', { service: 'postgres', databases: ['ledger'] });
    const my = await attachTo(owner, 'Ledger2', {
      service: 'mysql',
      version: '8.4',
      databases: ['ledger2'],
    });
    const theirs = await attachTo(other, 'Notes', {
      service: 'mysql',
      version: '8.4',
      databases: ['notes'],
    });
    const retired = await ServiceInstance.create({
      service: 'mysql',
      version: '5.7',
      projectId: null,
      port: 29_999,
    });
    const [mine, others] = [await listed(owner), await listed(other)];
    expect([
      theirs.instance.id === my.instance.id,
      mine.includes(pg.instance.id),
      mine.includes(my.instance.id),
      mine.includes(theirs.instance.id),
      others.includes(theirs.instance.id),
      others.includes(my.instance.id) || others.includes(pg.instance.id),
      [...mine, ...others].includes(retired.id),
    ]).toEqual([false, true, true, false, true, false, false]);
  });

  // High tier (authz: each action on another account's instance). Bug caught: another account
  // listing, starting, stopping or wiping a project's own instance (a wipe deletes its databases), or
  // told it exists by an answer that differs from a missing id's.
  test("High: authorization, another account's instance answers every action as a missing one", async () => {
    const own = await attachTo(owner, 'Vault', { service: 'postgres', databases: ['vault'] });
    const id = own.instance.id;
    const missing = 9_999_999;
    const answers = await Promise.all(
      ['start', 'stop', 'wipe'].flatMap((verb) => [
        h.api(other, 'POST', `/api/v1/service-instances/${id}/${verb}`),
        h.api(other, 'POST', `/api/v1/service-instances/${missing}/${verb}`),
      ]),
    );
    expect(answers.map(({ status, json }) => [status, json.error])).toEqual(
      ['start', 'stop', 'wipe'].flatMap(() => [
        [404, `No service instance ${id}`],
        [404, `No service instance ${missing}`],
      ]),
    );
    expect(await listed(other)).not.toContain(id);
    const after = (await h.api(owner, 'GET', '/api/v1/service-instances')).json.find(
      (row: { id: number }) => row.id === id,
    );
    expect(after?.state).toBe('running');
  });

  // High tier (data loss; the pushes). Bug caught: a wipe let through while a session holds the
  // instance; an instance change pushed to another account, one that attaches the same MySQL
  // version among them.
  test("High: data integrity, a wipe waits for the instance's leases, and its pushes reach only its owner", async () => {
    const mine = await attachTo(owner, 'Atlas', {
      service: 'mysql',
      version: '9.7',
      databases: ['atlas'],
    });
    await attachTo(other, 'Boreal', { service: 'mysql', version: '9.7', databases: ['boreal'] });
    const id = mine.instance.id;
    const { serviceInstances } = await import('../modules/services/services');
    const lease = serviceInstances().acquireLease(id, 'session-y');
    const held = await h.api(owner, 'POST', `/api/v1/service-instances/${id}/wipe`);
    lease.release();
    expect([held.status, held.json.error]).toEqual([
      409,
      'A running session holds this instance; wipe it once the session has ended',
    ]);
    const from = watcher.received.length;
    const stopped = await h.api(owner, 'POST', `/api/v1/service-instances/${id}/stop`);
    expect(stopped.status).toBe(202);
    await ownerSocket.next(
      (m) => m.kind === 'serviceInstance' && m.row.id === id && m.row.state === 'stopped',
    );
    expect(
      watcher.received
        .slice(from)
        .filter(
          (m: { kind?: string; row?: { id?: number } }) =>
            m.kind?.startsWith('serviceInstance') === true && m.row?.id === id,
        ),
    ).toEqual([]);
  });
});
