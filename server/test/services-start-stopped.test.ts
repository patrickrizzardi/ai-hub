import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { Instances } from '../modules/services/instances';
import type { ServiceEntry } from '../modules/services/projectTools';
import { setEnv } from './envVars';
import { createFakeServers } from './fakeServiceServers';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { until } from './polling';

/*
 * services_start's answer to a start the owner's Stop ended (projectTools.ts coolsDown), through
 * the real project tools, a real database and the fake Engine API. A recovery needs a start that
 * outlasts startTimeoutMs, 250 ms here so that the attach before it still starts within it on a
 * loaded machine, which is why this file holds the one test that needs it rather than shortening
 * it for services-tools.test.ts.
 */

let h: Harness;
let fake: FakeDaemon;
let restoreEnv = (): void => undefined;
let owner = 0;

const door = async (): Promise<Instances> =>
  (await import('../modules/services/services')).serviceInstances();

beforeAll(async () => {
  fake = await startFakeDaemon();
  restoreEnv = setEnv({ SERVICES_SOCKET: fake.socket });
  h = await startHarness();
  const { useServiceCatalog } = await import('../modules/services/services');
  useServiceCatalog(createFakeServers().registry, {
    pollMs: 1,
    startTimeoutMs: 250,
    recoveryReportMs: 5,
  });
  owner = await h.newUser();
  await h.api(owner, 'PATCH', '/api/v1/services/postgres', { enabled: true });
});

afterAll(async () => {
  (await door()).close();
  await h.stop();
  await fake.stop();
  restoreEnv();
});

spyOn(console, 'error').mockImplementation(() => undefined);

describe('a start the owner stopped', () => {
  test('High: a Stop during a start answers stopped with no cooldown, and the next call starts it (bug: the stopped start thrown as a failed one, so the tool put the instance on its retry cooldown and the agent\'s next services_start was refused for 15 s with "the last try failed", and the first answer told the agent the start had failed when it had been stopped)', async () => {
    const project = await h.newProject(owner, 'Stopped start');
    const made = await h.api(owner, 'POST', `/api/v1/projects/${project}/service-attachments`, {
      service: 'postgres',
      databases: ['stopped_db'],
    });
    expect(made.status).toBe(201);
    const { id } = (made.json as { instance: { id: number } }).instance;
    const instances = await door();
    await instances.stop(id).done;
    const target = { userId: owner, projectId: project, sessionId: crypto.randomUUID() };
    const { serviceProjectTools } = await import('../modules/services/services');
    const tools = serviceProjectTools();

    fake.behaviour.health = 'never';
    const first = tools.start(target, { waitMs: 5000 });
    // bounded by the test's own timeout, not a count a loaded machine can use up
    await until(async () => (await instances.find(id)).recovery != null, {
      unlimited: true,
      intervalMs: 2,
    });
    await instances.stop(id).done;
    // the call may read the row before the Stop has marked it stopped: only its problem is fixed
    const [stopped] = (await first).entries as Array<ServiceEntry>;
    expect(stopped?.problem).toContain('was stopped while it was starting');

    fake.behaviour.health = 'healthy';
    for (const container of fake.containers.values()) container.health = 'healthy';
    const second = await tools.start(target, { waitMs: 5000 });
    const [running] = second.entries as Array<ServiceEntry>;
    expect([running?.state, running?.problem]).toEqual(['running', null]);
  });
});
