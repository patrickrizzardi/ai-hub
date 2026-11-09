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
 * cross-account refusal per action, the shared wipe, and the pushes. Each test attaches its own
 * MySQL version, so tests that run side by side never share a shared instance.
 */

let h: Harness;
let fake: FakeDaemon;
let owner: number;
let other: number;
let watcher: SocketClient;
let ownerSocket: SocketClient;
let servers: FakeServers;

beforeAll(async () => {
  fake = await startFakeDaemon();
  Bun.env['SERVICES_SOCKET'] = fake.socket;
  h = await startHarness();
  servers = createFakeServers();
  const { useServiceCatalog } = await import('../modules/services/services');
  useServiceCatalog(servers.registry);
  owner = await h.newUser();
  other = await h.newUser();
  watcher = h.connect(other);
  ownerSocket = h.connect(owner);
  await Promise.all([watcher.opened, ownerSocket.opened]);
  await h.api(owner, 'PATCH', '/api/v1/services/postgres', { enabled: true });
  await h.api(owner, 'PATCH', '/api/v1/services/mysql', {
    enabled: true,
    allowedVersions: ['9.7', '8.4', '8.0', '5.7', '9.6', '8.1', '8.2'],
  });
});

afterAll(async () => {
  await watcher.close();
  await ownerSocket.close();
  const { serviceInstances } = await import('../modules/services/services');
  serviceInstances().close();
  await h.stop();
  await fake.stop();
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
  test('start, stop and wipe answer at once, and the end arrives as a push', async () => {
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
    // every attachment on it is the caller's own, so the wipe goes ahead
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
  // High tier (authz: the rule, once). Bug caught: an account listing an instance no project of
  // its own attaches (another account's per-project Postgres, a shared MySQL only another account
  // uses, or one nothing attaches), or not listing the shared one once its own project attaches it.
  test('an account sees the instances its projects own or attach, and no other', async () => {
    const { serviceInstances } = await import('../modules/services/services');
    const own = await attachTo(owner, 'Ledger', { service: 'postgres', databases: ['ledger'] });
    const shared = await attachTo(owner, 'Ledger2', {
      service: 'mysql',
      version: '8.4',
      databases: ['ledger2'],
    });
    const orphan = await serviceInstances().findOrCreate({
      service: 'mysql',
      version: '5.7',
      projectId: null,
    });
    const before = [await listed(owner), await listed(other)];
    await attachTo(other, 'Notes', { service: 'mysql', version: '8.4', databases: ['notes'] });
    const after = await listed(other);
    expect([
      before[0]?.includes(own.instance.id),
      before[0]?.includes(shared.instance.id),
      before[1]?.includes(own.instance.id),
      before[1]?.includes(shared.instance.id),
      after.includes(shared.instance.id),
      after.includes(own.instance.id),
      [...(before[0] ?? []), ...after].includes(orphan.id),
    ]).toEqual([true, true, false, false, true, false, false]);
  });

  // High tier (authz: each action on another account's instance). Bug caught: another account
  // listing, starting, stopping or wiping a project's own instance (a wipe deletes its databases), or
  // told it exists by an answer that differs from a missing id's.
  test("another account's instance answers every action as a missing one", async () => {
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

  // High tier (data loss across accounts; the pushes). Bug caught: an account wiping a shared
  // instance another account's project attaches (the volume holds both accounts' databases); the
  // account check judged before the lease, so an attach that wrote its rows and dropped its lease
  // between the two is wiped; a stop of it refused (a stop loses nothing); either account's
  // database gone after the refusal; an account that newly attaches a running shared instance not
  // told of it; an instance change of one account's own instance pushed to another account's
  // clients.
  test('a shared instance is not wiped while another account attaches it, and pushes stay with who sees them', async () => {
    const mine = await attachTo(owner, 'Atlas', {
      service: 'mysql',
      version: '9.7',
      databases: ['atlas'],
    });
    // the new account's clients learn of the running instance it now sees
    const otherMark = watcher.received.length;
    await attachTo(other, 'Boreal', { service: 'mysql', version: '9.7', databases: ['boreal'] });
    const id = mine.instance.id;
    await watcher.next(
      (m) =>
        watcher.received.indexOf(m) >= otherMark && m.kind === 'serviceInstance' && m.row.id === id,
    );
    // a session's lease is judged first: the refusal names it, whatever else attaches the instance
    const { serviceInstances: leased } = await import('../modules/services/services');
    const lease = leased().acquireLease(id, 'session-y');
    const held = await h.api(owner, 'POST', `/api/v1/service-instances/${id}/wipe`);
    lease.release();
    expect([held.status, held.json.error]).toEqual([
      409,
      'A running session holds this instance; wipe it once the session has ended',
    ]);
    const refused = await h.api(other, 'POST', `/api/v1/service-instances/${id}/wipe`);
    const server = servers.at(mine.instance.port);
    expect([
      refused.status,
      refused.json.code,
      server.databases.has('atlas'),
      server.databases.has('boreal'),
    ]).toEqual([409, 'instanceShared', true, true]);
    expect(refused.json.error).toContain("Another account's project uses this service");
    // an instance change of the owner's own Postgres, then one of the shared instance
    const own = await attachTo(owner, 'Private', { service: 'postgres', databases: ['private'] });
    const { serviceInstances } = await import('../modules/services/services');
    await serviceInstances().stop(own.instance.id).done;
    await ownerSocket.next(
      (m) =>
        m.kind === 'serviceInstance' && m.row.id === own.instance.id && m.row.state === 'stopped',
    );
    const stopped = await h.api(other, 'POST', `/api/v1/service-instances/${id}/stop`);
    expect(stopped.status).toBe(202);
    await watcher.next(
      (m) => m.kind === 'serviceInstance' && m.row.id === id && m.row.state === 'stopped',
    );
    expect(
      watcher.received.filter(
        (m: { kind?: string; row?: { id?: number } }) =>
          m.kind?.startsWith('serviceInstance') === true && m.row?.id === own.instance.id,
      ),
    ).toEqual([]);
  });

  // High tier (another account's names). Bug caught: a shared instance's stored log lines, shown
  // on the Services page and pushed, telling one account the database and user names of another
  // account's project on the same server.
  test("a shared instance's failure never names another account's databases or users", async () => {
    const mine = await attachTo(owner, 'Quill', {
      service: 'mysql',
      version: '9.6',
      databases: ['quill'],
    });
    const theirs = await attachTo(other, 'Secret Plans', {
      service: 'mysql',
      version: '9.6',
      databases: ['plans'],
    });
    const { default: ServiceInstance } = await import('../database/models/ServiceInstance');
    const projectOf = (user: string): string => user.replace(/^hub_p(\d+).*$/, '$1');
    const line = `Access denied for user '${theirs.user}'@'%' to database 'plans_s0123456789ab'; ${mine.user} reads quill`;
    await ServiceInstance.update(
      { state: 'failed', failure: line },
      { where: { id: mine.instance.id } },
    );
    const seen = (await h.api(owner, 'GET', '/api/v1/service-instances')).json.find(
      (row: { id: number }) => row.id === mine.instance.id,
    );
    expect([seen?.failure, projectOf(theirs.user) !== projectOf(mine.user)]).toEqual([
      `Access denied for user '[another account]'@'%' to database '[another account]'; ${mine.user} reads quill`,
      true,
    ]);
  });

  // High tier (the pushes when an account leaves). Bug caught: an account whose last attachment on
  // a shared instance goes still shown the instance (its clients keep a row it may no longer act
  // on), or told it is gone while another of its projects still attaches it.
  test('an account that leaves a shared instance is told, unless another project of its stays', async () => {
    const mine = await attachTo(owner, 'Cedar', {
      service: 'mysql',
      version: '8.2',
      databases: ['cedar'],
    });
    const second = await attachTo(other, 'Delta', {
      service: 'mysql',
      version: '8.2',
      databases: ['delta'],
    });
    const third = await attachTo(other, 'Ember', {
      service: 'mysql',
      version: '8.2',
      databases: ['ember'],
    });
    const id = mine.instance.id;
    const removed =
      (from: number): ((m: { kind?: string; row?: { id?: number } }) => boolean) =>
      (m) =>
        watcher.received.indexOf(m) >= from &&
        m.kind === 'serviceInstanceRemoved' &&
        m.row?.id === id;
    const first = watcher.received.length;
    expect((await h.api(other, 'DELETE', `/api/v1/service-attachments/${second.id}`)).status).toBe(
      200,
    );
    expect(await listed(other)).toContain(id);
    const later = watcher.received.length;
    expect((await h.api(other, 'DELETE', `/api/v1/service-attachments/${third.id}`)).status).toBe(
      200,
    );
    // the pushes of one instance go in order, so the first removal's check has run by the time
    // the second's arrives: every removal push from the first detach up to that one counts, so a
    // wrong one the first detach sent late is caught too
    const told = await watcher.next(removed(first));
    const upTo = watcher.received.indexOf(told);
    expect([
      watcher.received.slice(first, upTo + 1).filter(removed(first)).length,
      upTo >= later,
      await listed(other),
    ]).toEqual([1, true, expect.not.arrayContaining([id])]);
  });

  // High tier (another account's names in a failed start). Bug caught: a shared MySQL whose start
  // fails with log lines naming another account's user and database, sent whole to an account that
  // attaches there (the attach's error body), launches a session there (the turn's failure), or
  // deletes a project that attaches it (the delete's error body, which no service call site
  // scrubbed: the error itself must never carry the raw lines).
  test("a failed start's lines reach an account scrubbed of another account's names", async () => {
    const mine = await attachTo(owner, 'Lyra', {
      service: 'mysql',
      version: '8.1',
      databases: ['lyra'],
    });
    const theirs = await attachTo(other, 'Vega', {
      service: 'mysql',
      version: '8.1',
      databases: ['vega'],
    });
    // a project of the other account it will delete while the start fails
    const leaving = await attachTo(other, 'Rigel', {
      service: 'mysql',
      version: '8.1',
      databases: ['rigel'],
    });
    const id = mine.instance.id;
    const { serviceInstances, serviceRuntime } = await import('../modules/services/services');
    const { containerName } = await import('../modules/services/containers');
    const row = await (await import('../database/models/ServiceInstance')).default.findByPk(id);
    const container = row === null ? '' : containerName(row);
    await serviceInstances().stop(id).done;
    fake.behaviour.logs = [
      `Access denied for user '${mine.user}'@'%' to database 'lyra_s0123456789ab'`,
    ];
    // this instance's start only: the other tests run beside this one
    fake.behaviour.fail = {
      path: new RegExp(`/containers/${container}/start$`),
      status: 500,
      message: 'cannot start',
    };
    const project = await h.newProject(other, 'Orion');
    const attached = await h.api(other, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'mysql',
      version: '8.1',
      databases: ['orion'],
    });
    const launched = await serviceRuntime()
      .projectRuntimeEnv(theirs.projectId, { consumer: 'hub', sessionId: null })
      .then(
        () => '',
        (error: unknown) =>
          `${error instanceof Error ? error.message : String(error)}\n${((error as { logLines?: Array<string> }).logLines ?? []).join('\n')}`,
      );
    // a project's delete starts the shared server to drop its databases, and fails with it
    const deleted = await h.api(other, 'DELETE', `/api/v1/projects/${leaving.projectId}`);
    fake.behaviour.fail = null;
    fake.behaviour.logs = [];
    const body = JSON.stringify(attached.json);
    const gone = JSON.stringify(deleted.json);
    expect([
      attached.status,
      body.includes(mine.user),
      body.includes('lyra'),
      body.includes('[another account]'),
      launched.includes(mine.user),
      launched.includes('lyra'),
      launched.includes('[another account]'),
      deleted.status,
      gone.includes(mine.user),
      gone.includes('lyra'),
      gone.includes('[another account]'),
    ]).toEqual([409, false, false, true, false, false, true, 409, false, false, true]);
    expect(theirs.instance.id).toBe(id);
  });
});
