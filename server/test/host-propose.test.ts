import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  HOST_ADMIN_END,
  HOST_ADMIN_RUN,
  HOST_ADMIN_STATUS,
  HOST_OBSERVE,
  HOST_TOOLS,
  startHostWorld,
} from './hostAccessWorld';
import type { HostRun, HostWorld, Owner } from './hostAccessWorld';
import type { Harness } from './harness';

/*
 * R2, R3 and R4, from the grant contract (card #336): an agent cannot give a host tool to an agent
 * through a library change. write_agent, kind agent:
 *  - a create, or an update whose `tools` adds a host tool the agent does not have, is refused at
 *    propose (no request row stored);
 *  - an update that keeps a host tool the agent already has is accepted;
 *  - approving a pending request that adds one is refused, and the request stays pending.
 *
 * All High tier (authorization, and data integrity of what an approval writes). The proposer's user
 * is the hub admin in one row and another user in the other (the refusal must not depend on who
 * proposes). Each refusal test ends with its accepted twin, because a propose that refuses
 * everything would pass the refusals.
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

beforeEach(() => {
  world.resetHostEnv();
});

const WRITE_AGENT = 'mcp__hub__write_agent';

interface Proposer {
  owner: Owner;
  run: HostRun;
}

// A user (the hub admin, or not) with an agent holding write_agent, in a session.
const proposer = async (isHubAdmin: boolean): Promise<Proposer> => {
  // somebody else is the hub admin when the proposer is not
  if (!isHubAdmin) await world.newOwner(true);
  const owner = await world.newOwner(isHubAdmin);
  const writerId = await world.newHostAgent(owner, 'Writer', ['Read', WRITE_AGENT]);
  return { owner, run: await world.startSession(owner, writerId) };
};

const createInput = (name: string, tools: Array<string>) => ({
  reason: 'a helper',
  name,
  definition: 'You help.',
  defaultModel: 'haiku',
  defaultEffort: 'low',
  tools,
});

interface StoredChange {
  id: number;
  status: string;
  proposed: { tools: Array<string> };
}

const changes = async (owner: Owner): Promise<Array<StoredChange>> =>
  (await hub.api(owner.user, 'GET', '/api/v1/library-changes?status=all'))
    .json as Array<StoredChange>;

const agentTools = async (owner: Owner, agentId: number): Promise<Array<string>> =>
  (await hub.api(owner.user, 'GET', `/api/v1/agents/${agentId}`)).json.tools as Array<string>;

// The agent save keeps one canonical order; the contract is the set.
const sorted = (tools: Array<string>): Array<string> => tools.toSorted();

// A tool name the agent schema does not list is refused with this text (an unknown name, not a grant
// check). Once the host tools are valid names, a refusal here is the grant's, so a refusal that
// carries it is the wrong one.
const expectNotUnknownTool = (text: string): void => {
  expect(text).not.toContain('Invalid type');
};

const SUBMITTED = /^Submitted as change \d+ for the owner's approval\./;

const WHO: Array<[string, boolean]> = [
  ['the hub admin', true],
  ['a user who is not the hub admin', false],
];

describe('R2: write_agent create adding a host tool', () => {
  // High tier (authorization). Bug caught, one row per user kind: a create that stores a request
  // for an agent born with a host tool, so the owner approves a grant the save would refuse; the
  // check covering one host tool only; a refusal that stores the request anyway or refuses the
  // same create without the host tool.
  test.each(WHO)(
    '%s: every host tool is refused at propose, no request stored',
    async (_who, isHubAdmin) => {
      const { owner, run } = await proposer(isHubAdmin);
      for (const tool of HOST_TOOLS) {
        const outcome = await world.call(
          run,
          WRITE_AGENT,
          createInput(`Born ${tool}`, ['Read', tool]),
        );
        expect([tool, outcome.refused]).toEqual([tool, true]);
        expectNotUnknownTool(outcome.text);
      }
      expect(await changes(owner)).toEqual([]);

      const twin = await world.call(run, WRITE_AGENT, createInput('Born plain', ['Read']));
      expect([twin.refused, twin.text]).toEqual([false, expect.stringMatching(SUBMITTED)]);
      expect(await changes(owner)).toHaveLength(1);
    },
  );
});

describe('R3: write_agent update adding a host tool', () => {
  // High tier (authorization). Bug caught: an update that adds a host tool to an agent without one,
  // or a second, different host tool to an agent that has one (a check that reads "has any host
  // tool"); a refusal that stores the request; a propose that refuses every update.
  test.each(WHO)(
    '%s: adding a host tool is refused at propose, no request stored',
    async (_who, isHubAdmin) => {
      const { owner, run } = await proposer(isHubAdmin);
      const plain = await world.newHostAgent(owner, 'Plain', ['Read']);
      const holder = await world.newHostAgent(owner, 'Holder', ['Read', HOST_OBSERVE]);

      for (const tool of HOST_TOOLS) {
        const onPlain = await world.call(run, WRITE_AGENT, {
          agentId: plain,
          reason: 'add',
          tools: ['Read', tool],
        });
        expect(['plain', tool, onPlain.refused]).toEqual(['plain', tool, true]);
        expectNotUnknownTool(onPlain.text);
      }
      for (const tool of [HOST_ADMIN_RUN, HOST_ADMIN_STATUS, HOST_ADMIN_END]) {
        const onHolder = await world.call(run, WRITE_AGENT, {
          agentId: holder,
          reason: 'add another',
          tools: ['Read', HOST_OBSERVE, tool],
        });
        expect(['holder', tool, onHolder.refused]).toEqual(['holder', tool, true]);
        expectNotUnknownTool(onHolder.text);
      }
      expect(await changes(owner)).toEqual([]);

      const twin = await world.call(run, WRITE_AGENT, {
        agentId: plain,
        reason: 'a Grep',
        tools: ['Read', 'Grep'],
      });
      expect([twin.refused, twin.text]).toEqual([false, expect.stringMatching(SUBMITTED)]);
      expect(await changes(owner)).toHaveLength(1);
    },
  );

  // High tier (authorization). Bug caught: an update that keeps the host tool the agent already has
  // refused at propose or at approval, which would make a host agent impossible to edit through a
  // request; an approval that drops the kept tool.
  test('an update keeping the host tool the agent already has is accepted, and approves', async () => {
    const { owner, run } = await proposer(true);
    const holder = await world.newHostAgent(owner, 'Holder', ['Read', HOST_OBSERVE]);

    const keeping = await world.call(run, WRITE_AGENT, {
      agentId: holder,
      reason: 'a Grep',
      tools: ['Read', HOST_OBSERVE, 'Grep'],
    });
    expect([keeping.refused, keeping.text]).toEqual([false, expect.stringMatching(SUBMITTED)]);
    const [stored] = await changes(owner);
    expect(sorted(stored?.proposed.tools ?? [])).toEqual(sorted(['Read', HOST_OBSERVE, 'Grep']));

    const approved = await hub.api(
      owner.user,
      'POST',
      `/api/v1/library-changes/${stored?.id}/approve`,
    );
    expect(approved.status).toBe(200);
    expect(sorted(await agentTools(owner, holder))).toEqual(sorted(['Read', HOST_OBSERVE, 'Grep']));
  });
});

describe('R4: approving a pending request that adds a host tool', () => {
  const operations: Array<[string, boolean]> = [
    ['an update', false],
    ['a create', true],
  ];
  const rows = operations.flatMap(([operation, isCreate]) =>
    HOST_TOOLS.map((tool): [string, string, boolean] => [operation, tool, isCreate]),
  );

  // High tier (authorization). Bug caught, one row per operation and tool: the grant checked only
  // when a request is proposed, so a request that reached the table another way (here, a proposal
  // whose tools are rewritten in the database) is approved and gives the agent the tool; an
  // approval that is refused but decides the request, or half applies it (the agent created
  // without its tools, or any other field written).
  test.each(rows)(
    '%s adding %s is refused at approval and stays pending',
    async (_operation, tool, isCreate) => {
      const { owner, run } = await proposer(true);
      const target = await world.newHostAgent(owner, 'Target', ['Read']);
      const name = `Pending ${crypto.randomUUID()}`;
      const proposal = isCreate
        ? createInput(name, ['Read'])
        : { agentId: target, reason: 'a Grep', tools: ['Read', 'Grep'] };
      const submitted = await world.call(run, WRITE_AGENT, proposal);
      expect(submitted.text).toMatch(SUBMITTED);
      const [pending] = await changes(owner);
      expect(pending?.status).toBe('pending');

      // the request as if it had been stored with the host tool
      const rewritten = JSON.stringify(isCreate ? ['Read', tool] : ['Read', 'Grep', tool]);
      await world.execute(
        `UPDATE "libraryChanges"
          SET "proposed" = jsonb_set("proposed", '{tools}', CAST(:tools AS jsonb))
        WHERE "id" = :id`,
        { tools: rewritten, id: pending?.id ?? 0 },
      );

      const refused = await hub.api(
        owner.user,
        'POST',
        `/api/v1/library-changes/${pending?.id}/approve`,
      );
      expectNotUnknownTool(refused.text);
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.status).toBeLessThan(500);
      const [after] = await changes(owner);
      expect(after?.status).toBe('pending');
      expect(await agentTools(owner, target)).toEqual(['Read']);
      const agents = (await hub.api(owner.user, 'GET', '/api/v1/agents')).json as Array<{
        name: string;
      }>;
      expect(agents.map((agent) => agent.name)).not.toContain(name);
    },
  );
});
