import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  HOST_ADMIN_END,
  HOST_ADMIN_RUN,
  HOST_ADMIN_STATUS,
  HOST_OBSERVE,
  HOST_TOOLS,
  secondsFromNow,
  startHostWorld,
  VALID_HOST_INPUT,
} from './hostAccessWorld';
import type { HostWorld } from './hostAccessWorld';
import type { Harness } from './harness';

/*
 * R1 and R5, from the grant contract (card #336): a host tool is granted only when the agent's
 * user is the hub admin AND the tool is on the agent's tool list, and every call re-checks both.
 * The agent save refuses a host tool for a user who is not the hub admin.
 *
 * Both are High tier (authorization). Every refusal here is read two ways: the answer, and the
 * audit table, which stays empty (a refusal before any run writes no row). A refusal-only test
 * passes against code that refuses everything, so each test ends with the granted twin of the
 * call, which must write its audit row (the transport is a closed port: the row is `failed`, and
 * only its existence is read here).
 */

let world: HostWorld;
let hub: Harness;

beforeAll(async () => {
  world = await startHostWorld();
  hub = world.hub;
});

afterAll(async () => {
  await world.stop();
});

beforeEach(async () => {
  world.resetHostEnv();
  await world.clearHostRows();
});

const agentBody = (name: string, tools: Array<string>) => ({
  name,
  definition: `You are ${name}.`,
  defaultModel: 'haiku',
  defaultEffort: 'low',
  tools,
  ruleIds: [],
  runbookIds: [],
  roleIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
  projectIds: [],
});

describe('R1: a host tool without a grant', () => {
  // High tier (authorization). Bug caught, one tool each: a host tool that runs for an agent whose
  // tool list lacks it because only the user is checked (or only the open session, for the three
  // admin tools); a refusal that still writes an audit row; a refused host_admin_end that ends the
  // open session anyway.
  test('an agent without the tool on its list is refused all four tools, nothing runs, no audit row', async () => {
    const owner = await world.newOwner(true);
    const bare = await world.newHostAgent(owner, 'Bare', ['Read']);
    const granted = await world.newHostAgent(owner, 'Granted', ['Read', ...HOST_TOOLS]);
    const bareRun = await world.startSession(owner, bare);
    const bareOpen = await world.seedAdminSession({
      userId: owner.user,
      sessionId: bareRun.sessionId,
      status: 'open',
      expiresAt: secondsFromNow(1800),
    });

    for (const tool of HOST_TOOLS) {
      const outcome = await world.call(bareRun, tool, VALID_HOST_INPUT[tool] ?? {});
      expect([tool, outcome.refused]).toEqual([tool, true]);
    }
    expect(await world.commands(owner.user)).toEqual([]);
    expect((await world.adminSession(bareOpen))?.status).toBe('open');

    // the granted twin: the same call by an agent that has the tool writes its audit row
    const grantedRun = await world.startSession(owner, granted);
    const twin = await world.call(grantedRun, HOST_OBSERVE, { probe: 'ports' });
    expect(twin.present).toBe(true);
    expect(await world.commands(owner.user)).toHaveLength(1);
  });

  // High tier (authorization). Bug caught: the grant read once when the run starts, so a tool the
  // owner unticks (the agent save) keeps working until the run ends; an untick that refuses the
  // wrong tools (all of them, or none beyond the one removed).
  test('a tool unticked mid-run is refused on the next call, the others on the list still work', async () => {
    const owner = await world.newOwner(true);
    const agentId = await world.newHostAgent(owner, 'Ticked', ['Read', ...HOST_TOOLS]);
    const run = await world.startSession(owner, agentId);
    const openId = await world.seedAdminSession({
      userId: owner.user,
      sessionId: run.sessionId,
      status: 'open',
      expiresAt: secondsFromNow(1800),
    });

    // granted before the untick: the call reaches the audit table
    expect((await world.call(run, HOST_OBSERVE, { probe: 'ports' })).present).toBe(true);
    expect(await world.commands(owner.user)).toHaveLength(1);

    const saved = (await hub.api(owner.user, 'GET', `/api/v1/agents/${agentId}`)).json;
    const untick = async (tools: Array<string>): Promise<void> => {
      const put = await hub.api(owner.user, 'PUT', `/api/v1/agents/${agentId}`, {
        ...saved,
        tools,
      });
      expect(put.status).toBe(200);
    };

    await untick(['Read', HOST_ADMIN_RUN, HOST_ADMIN_STATUS, HOST_ADMIN_END]);
    const observe = await world.call(run, HOST_OBSERVE, { probe: 'ports' });
    expect([observe.present, observe.refused]).toEqual([true, true]);
    expect(await world.commands(owner.user)).toHaveLength(1);
    // a tool still on the list is not refused by the untick of another
    const status = await world.call(run, HOST_ADMIN_STATUS, {});
    expect([status.present, status.refused]).toEqual([true, false]);

    await untick(['Read']);
    for (const tool of HOST_TOOLS) {
      const outcome = await world.call(run, tool, VALID_HOST_INPUT[tool] ?? {});
      expect([tool, outcome.present, outcome.refused]).toEqual([tool, true, true]);
    }
    expect(await world.commands(owner.user)).toHaveLength(1);
    expect((await world.adminSession(openId))?.status).toBe('open');
  });
});

describe('R5: a grant by a user who is not the hub admin', () => {
  // High tier (authorization). Bug caught, one tool each: the agent save accepting a host tool
  // from a user who is not the hub admin (create or update), so the grant exists for the call
  // check to be the only guard; a refused save that still writes the agent or changes its tools; a
  // save that refuses the hub admin too.
  test.each(HOST_TOOLS.map((tool) => [tool]))(
    'the agent save refuses %s for a user who is not the hub admin, and accepts it for the admin',
    async (tool) => {
      const admin = await world.newOwner(true);
      const stranger = await world.newOwner(false);
      const name = `Escalator ${crypto.randomUUID()}`;
      const names = async (user: number): Promise<Array<string>> =>
        ((await hub.api(user, 'GET', '/api/v1/agents')).json as Array<{ name: string }>).map(
          (agent) => agent.name,
        );

      const created = await hub.api(
        stranger.user,
        'POST',
        '/api/v1/agents',
        agentBody(name, ['Read', tool]),
      );
      // not the schema's text for a tool name it does not list (a hub that knows no host tools)
      expect(created.text).not.toContain('Invalid type');
      expect(created.status).toBeGreaterThanOrEqual(400);
      expect(created.status).toBeLessThan(500);
      expect(await names(stranger.user)).not.toContain(name);

      const own = await hub.newAgent(stranger.user, { name: `Own ${name}`, tools: ['Read'] });
      const saved = (await hub.api(stranger.user, 'GET', `/api/v1/agents/${own}`)).json;
      const updated = await hub.api(stranger.user, 'PUT', `/api/v1/agents/${own}`, {
        ...saved,
        tools: ['Read', tool],
      });
      expect(updated.text).not.toContain('Invalid type');
      expect(updated.status).toBeGreaterThanOrEqual(400);
      expect(updated.status).toBeLessThan(500);
      expect((await hub.api(stranger.user, 'GET', `/api/v1/agents/${own}`)).json.tools).toEqual([
        'Read',
      ]);

      // the hub admin's own save is accepted: the refusal is about the user, not the tool name
      const accepted = await hub.api(
        admin.user,
        'POST',
        '/api/v1/agents',
        agentBody(name, ['Read', tool]),
      );
      expect(accepted.status).toBe(201);
      expect(accepted.json.tools).toContain(tool);
    },
  );

  // High tier (authorization). Bug caught: a call check that trusts the stored tool list alone, so
  // an agent saved before its owner stopped being the hub admin (or never was: a list written
  // around the save) still runs host tools; a hub admin change mid-run not taking effect.
  test('an agent holding a host tool is refused when its user is not the hub admin, also mid-run', async () => {
    const admin = await world.newOwner(true);
    const stranger = await world.newOwner(false);
    const strangerAgent = await world.newHostAgent(stranger, 'Stranger', ['Read', ...HOST_TOOLS]);
    const strangerRun = await world.startSession(stranger, strangerAgent);
    // an open admin session of the stranger's session, so the grant is the only thing refusing
    await world.seedAdminSession({
      userId: stranger.user,
      sessionId: strangerRun.sessionId,
      status: 'open',
      expiresAt: secondsFromNow(1800),
    });
    for (const tool of HOST_TOOLS) {
      const outcome = await world.call(strangerRun, tool, VALID_HOST_INPUT[tool] ?? {});
      expect([tool, outcome.refused]).toEqual([tool, true]);
    }
    expect(await world.commands(stranger.user)).toEqual([]);
    await world.clearHostRows();

    // the hub admin's identical agent is granted: its call writes a row
    const adminAgent = await world.newHostAgent(admin, 'Admin', ['Read', ...HOST_TOOLS]);
    const adminRun = await world.startSession(admin, adminAgent);
    expect((await world.call(adminRun, HOST_OBSERVE, { probe: 'ports' })).present).toBe(true);
    expect(await world.commands(admin.user)).toHaveLength(1);

    // the hub admin changes while the run is open: the next call is refused, no new row
    world.setEnv('HUB_ADMIN_USER_ID', String(stranger.user));
    const afterChange = await world.call(adminRun, HOST_OBSERVE, { probe: 'ports' });
    expect(afterChange.refused).toBe(true);
    expect(await world.commands(admin.user)).toHaveLength(1);
  });
});
