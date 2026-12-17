import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { unwrapNote } from '../modules/notes/errors';

/*
 * Roles, role links, exclusions, the agent's resolved rules and runbooks, bulk edit, the tool
 * catalog and the "row updated" push, through the real HTTP layer and a real database
 * (harness.ts). Run with the compose stack up: see the harness header.
 */

let h: Harness;

beforeAll(async () => {
  // the count seam: a count is the text's length, so a test can tell what was measured
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

// every response here is whatever the endpoint answered; tests read fields off it directly
// oxlint-disable-next-line typescript/no-explicit-any -- see above
type Json = any;

const create = async (user: number, path: string, body: object, status = 201): Promise<Json> => {
  const res = await h.api(user, 'POST', `/api/v1/${path}`, body);
  expect(res.status).toBe(status);
  return res.json;
};

const role = async (user: number, name: string): Promise<number> =>
  (await create(user, 'roles', { name })).id as number;

const rule = async (user: number, name: string, extra: object = {}): Promise<number> =>
  (
    await create(user, 'rules', {
      name,
      description: `About ${name}`,
      content: `Content of ${name}`,
      trigger: { by: 'ALWAYS' },
      ...extra,
    })
  ).id as number;

const runbook = async (user: number, name: string, extra: object = {}): Promise<number> =>
  (
    await create(user, 'runbooks', {
      name,
      description: `About ${name}`,
      content: `Body of ${name}`,
      ...extra,
    })
  ).id as number;

const agentBody = (name: string, extra: object = {}): object => ({
  name,
  definition: `You are ${name}.`,
  defaultModel: 'haiku',
  defaultEffort: 'low',
  tools: [],
  ...extra,
});

const agent = async (user: number, name: string, extra: object = {}): Promise<number> =>
  (await create(user, 'agents', agentBody(name, extra))).id as number;

const getAgent = async (user: number, id: number): Promise<Json> => {
  const res = await h.api(user, 'GET', `/api/v1/agents/${id}`);
  expect(res.status).toBe(200);
  return res.json;
};

// stores token counts the way the count worker does, so a test can set the figures it expects
const setTokens = async (
  table: 'rules' | 'runbooks',
  id: number,
  tokens: number | null,
): Promise<void> => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(
    `UPDATE "${table}" SET "headerTokens" = ${tokens ?? 'NULL'}, "contentTokens" = ${tokens ?? 'NULL'} WHERE "id" = ${id}`,
  );
};

// First in the file on purpose: measureMissing measures every row the database holds.
describe('the "row updated" push', () => {
  // High tier (data integrity: what a client believes about a row). Bug caught: a count that lands
  // after a save never reaching the open client, a push sent to one connection only, or to another
  // user's connections (a leak of row contents), or sent twice for one row, or an agent's prompt
  // total left stale when the count of a rule it gets lands.
  test("a measured count reaches every connection of the owner once, and nobody else's", async () => {
    const owner = await h.newUser();
    await h.newAccount(owner);
    const stranger = await h.newUser();
    const [one, two, other] = [h.connect(owner), h.connect(owner), h.connect(stranger)];
    await Promise.all([one.opened, two.opened, other.opened]);
    const saved = await rule(owner, 'Counted');
    const worker = await agent(owner, 'Counted worker');
    // gets the rule, so its prompt total moves when the rule's count lands
    const getter = await agent(owner, 'Counted getter', { ruleIds: [saved] });
    expect((await h.api(owner, 'GET', `/api/v1/rules/${saved}`)).json.contentTokens).toBeNull();
    const totalBefore = ((await h.api(owner, 'GET', '/api/v1/agents')).json as Array<Json>).find(
      (row) => row.id === getter,
    )?.promptTokens;

    const { measureMissing } = await import('../modules/library/tokenCounts');
    await measureMissing();

    const isRule = (message: Json): boolean =>
      message.type === 'rowUpdated' && message.kind === 'rule';
    const isAgent = (message: Json): boolean =>
      message.type === 'rowUpdated' &&
      message.kind === 'agent' &&
      message.row.id === worker &&
      message.row.definitionTokens !== null;
    // the meter's own reads of the owner's secret push rows too, with the total as it was
    const isGetter = (message: Json): boolean =>
      message.type === 'rowUpdated' &&
      message.kind === 'agent' &&
      message.row.id === getter &&
      message.row.promptTokens !== totalBefore;
    for (const client of [one, two]) {
      const rulePush = await client.next(isRule);
      expect(rulePush.row.id).toBe(saved);
      expect(rulePush.row.contentTokens).toBeGreaterThan(0);
      expect(rulePush.row.headerTokens).toBeGreaterThan(0);
      expect(rulePush.row.roleIds).toEqual([]);
      // the agent that gets the rule is pushed with the total the count changed
      const getterPush = await client.next(isGetter);
      expect(getterPush.row.promptTokens).toBeGreaterThan(totalBefore);
      expect(getterPush.row.promptComplete).toBe(false);
      const agentPush = await client.next(isAgent);
      expect(agentPush.row.id).toBe(worker);
      expect(agentPush.row.definitionTokens).toBeGreaterThan(0);
      expect(client.received.filter(isRule)).toHaveLength(1);
    }
    expect(other.received.filter((message: Json) => message.type === 'rowUpdated')).toEqual([]);
    await Promise.all([one.close(), two.close(), other.close()]);
  });
});

describe('the roles endpoints', () => {
  // Medium tier (an endpoint and the error state a caller handles differently). Bug caught: a
  // duplicate name that differs only in case answering 201 (or 500), a rename that cannot keep a
  // role's own name, a list in the database's collation order, and a name taken by another user
  // blocking this one.
  test('create, list, get, rename and delete, with names unique per user ignoring case', async () => {
    const user = await h.newUser();
    const other = await h.newUser();
    const created = await create(user, 'roles', { name: '  Front   end ' });
    expect(created.name).toBe('Front end');
    const qa = await create(user, 'roles', { name: 'qa' });
    await create(user, 'roles', { name: 'Back end' });

    const duplicate = await h.api(user, 'POST', '/api/v1/roles', { name: 'QA' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.json.error).toContain('already have');
    expect((await h.api(user, 'POST', '/api/v1/roles', { name: 'FRONT END' })).status).toBe(409);
    expect((await h.api(other, 'POST', '/api/v1/roles', { name: 'QA' })).status).toBe(201);

    expect(
      ((await h.api(user, 'GET', '/api/v1/roles')).json as Array<Json>).map((r) => r.name),
    ).toEqual(['Back end', 'Front end', 'qa']);
    const renamed = await h.api(user, 'PUT', `/api/v1/roles/${qa.id}`, { name: 'QA' });
    expect(renamed.status).toBe(200);
    expect(renamed.json.name).toBe('QA');
    expect((await h.api(user, 'PUT', `/api/v1/roles/${qa.id}`, { name: 'back end' })).status).toBe(
      409,
    );
    expect((await h.api(user, 'GET', `/api/v1/roles/${qa.id}`)).json.name).toBe('QA');

    expect((await h.api(user, 'DELETE', `/api/v1/roles/${qa.id}`)).status).toBe(204);
    expect((await h.api(user, 'GET', `/api/v1/roles/${qa.id}`)).status).toBe(404);
  });

  // High tier (authorization). Bug caught: a roles endpoint, a role link or an exclusion that
  // forgets to scope by user, so user B reads, renames, deletes or links user A's role (an IDOR),
  // or links user A's rule as an exclusion, silently or as a 500 from the database key.
  test("user B cannot reach user A's roles, join them, or exclude A's rules", async () => {
    const a = await h.newUser();
    const b = await h.newUser();
    const theirs = await role(a, 'Theirs');
    const theirRule = await rule(a, 'Their rule');
    const theirRunbook = await runbook(a, 'Their runbook');
    const item = `/api/v1/roles/${theirs}`;

    expect((await h.api(b, 'GET', item)).status).toBe(404);
    expect((await h.api(b, 'PUT', item, { name: 'Taken' })).status).toBe(404);
    expect((await h.api(b, 'DELETE', item)).status).toBe(404);
    expect((await h.api(b, 'GET', `${item}/delete-impact`)).status).toBe(404);
    expect((await h.api(b, 'GET', `${item}/join-preview?itemKind=rule`)).status).toBe(404);
    expect((await h.api(b, 'GET', '/api/v1/roles')).json).toEqual([]);

    const myRule = await rule(b, 'Mine');
    const refused: Array<[string, string, object]> = [
      ['POST', 'agents', agentBody('A', { roleIds: [theirs] })],
      ['POST', 'agents', agentBody('A', { excludedRuleIds: [theirRule] })],
      ['POST', 'agents', agentBody('A', { excludedRunbookIds: [theirRunbook] })],
      [
        'POST',
        'rules',
        {
          name: 'R',
          description: 'd',
          content: 'c',
          trigger: { by: 'ALWAYS' },
          roleIds: [theirs],
        },
      ],
      ['POST', 'runbooks', { name: 'B', description: 'd', content: 'c', roleIds: [theirs] }],
    ];
    for (const [method, path, body] of refused) {
      expect((await h.api(b, method, `/api/v1/${path}`, body)).status).toBe(404);
    }
    const mine = await agent(b, 'Mine');
    const update = await h.api(
      b,
      'PUT',
      `/api/v1/agents/${mine}`,
      agentBody('Mine', {
        roleIds: [theirs],
        ruleIds: [],
        runbookIds: [],
        projectIds: [],
        excludedRuleIds: [],
        excludedRunbookIds: [],
      }),
    );
    expect(update.status).toBe(404);
    const updateRule = await h.api(b, 'PUT', `/api/v1/rules/${myRule}`, {
      name: 'Mine',
      description: 'd',
      content: 'c',
      trigger: { by: 'ALWAYS' },
      roleIds: [theirs],
    });
    expect(updateRule.status).toBe(404);

    expect((await getAgent(b, mine)).roleIds).toEqual([]);
    expect((await h.api(b, 'GET', `/api/v1/rules/${myRule}`)).json.roleIds).toEqual([]);
    expect((await h.api(b, 'GET', '/api/v1/agents')).json).toHaveLength(1);
    expect((await h.api(a, 'GET', item)).status).toBe(200);
  });

  // High tier (data integrity). Bug caught: a role delete that leaves the role on an agent, rule or
  // runbook (a ghost id the client cannot resolve), takes items an agent still gets through another
  // role, or erases an agent's own exclusions with it.
  test('deleting a role detaches it everywhere and touches nothing else', async () => {
    const user = await h.newUser();
    const [r1, r2] = [await role(user, 'One'), await role(user, 'Two')];
    const viaOne = await rule(user, 'Via one', { roleIds: [r1] });
    const viaTwo = await rule(user, 'Via two', { roleIds: [r2] });
    const excluded = await rule(user, 'Excluded', { roleIds: [r1] });
    const book = await runbook(user, 'Book', { roleIds: [r1, r2] });
    const worker = await agent(user, 'Worker', {
      roleIds: [r1, r2],
      excludedRuleIds: [excluded],
    });

    expect((await h.api(user, 'DELETE', `/api/v1/roles/${r1}`)).status).toBe(204);

    const after = await getAgent(user, worker);
    expect(after.roleIds).toEqual([r2]);
    expect(after.excludedRuleIds).toEqual([excluded]);
    expect((await h.api(user, 'GET', `/api/v1/rules/${viaOne}`)).json.roleIds).toEqual([]);
    expect((await h.api(user, 'GET', `/api/v1/rules/${viaTwo}`)).json.roleIds).toEqual([r2]);
    expect((await h.api(user, 'GET', `/api/v1/runbooks/${book}`)).json.roleIds).toEqual([r2]);
    const attached = (after.rules.groups as Array<Json>)
      .flatMap((group) => group.items as Array<Json>)
      .filter((entry) => entry.attached)
      .map((entry) => entry.name);
    expect(attached).toEqual(['Via two']);
    expect(after.runbooks.attachedCount).toBe(1);
    expect((await h.api(user, 'GET', `/api/v1/roles/${r1}`)).status).toBe(404);
  });

  // Medium tier (an endpoint's answer the client shows before a destructive step). Bug caught: an
  // impact that lists items the agent keeps (by hand, or through its other role) or already
  // excluded, or that counts them in the delta.
  test('delete-impact lists only what an agent would really stop getting', async () => {
    const user = await h.newUser();
    const [dev, qa] = [await role(user, 'Dev'), await role(user, 'QA')];
    const onlyDev = await rule(user, 'Only dev', { roleIds: [dev] });
    const both = await rule(user, 'Both', { roleIds: [dev, qa] });
    const byHand = await rule(user, 'By hand', { roleIds: [dev] });
    const dropped = await rule(user, 'Dropped', { roleIds: [dev] });
    const book = await runbook(user, 'Book', { roleIds: [dev] });
    for (const id of [onlyDev, both, byHand, dropped]) await setTokens('rules', id, 10);
    await setTokens('runbooks', book, 4);
    const hit = await agent(user, 'Hit', {
      roleIds: [dev, qa],
      ruleIds: [byHand],
      excludedRuleIds: [dropped],
    });
    await agent(user, 'Untouched', { roleIds: [qa] });

    const impact = (await h.api(user, 'GET', `/api/v1/roles/${dev}/delete-impact`)).json;
    expect(impact.role).toEqual({ id: dev, name: 'Dev' });
    expect(impact.agents).toHaveLength(1);
    expect(impact.agents[0].agent).toEqual({ id: hit, name: 'Hit' });
    expect(impact.agents[0].lostRules.map((r: Json) => r.name)).toEqual(['Only dev']);
    expect(impact.agents[0].lostRunbooks.map((r: Json) => r.name)).toEqual(['Book']);
    expect(impact.agents[0].delta).toEqual({ upFront: -14, onDemand: 0, complete: true });
    expect((await getAgent(user, hit)).roleIds).toEqual([dev, qa]);
  });

  // Medium tier (an endpoint). Bug caught: a join preview that lists agents that already get the
  // item (by hand, by another role) or exclude it, prices an unsaved item, or writes.
  test('join-preview lists the agents the role would newly give an item, and prices it', async () => {
    const user = await h.newUser();
    const [dev, qa] = [await role(user, 'Dev'), await role(user, 'QA')];
    const item = await rule(user, 'Item', { roleIds: [qa], trigger: { by: 'RELEVANCE' } });
    await setTokens('rules', item, 12);
    const joins = await agent(user, 'Joins', { roleIds: [dev] });
    await agent(user, 'Has it', { roleIds: [dev, qa] });
    await agent(user, 'By hand', { roleIds: [dev], ruleIds: [item] });
    await agent(user, 'Excludes', { roleIds: [dev], excludedRuleIds: [item] });
    await agent(user, 'No role');

    const preview = (
      await h.api(user, 'GET', `/api/v1/roles/${dev}/join-preview?itemKind=rule&itemId=${item}`)
    ).json;
    expect(preview.role).toEqual({ id: dev, name: 'Dev' });
    expect(preview.agents).toEqual([
      {
        agent: { id: joins, name: 'Joins' },
        delta: { upFront: 0, onDemand: 12, complete: true },
      },
    ]);

    const unsaved = (await h.api(user, 'GET', `/api/v1/roles/${dev}/join-preview?itemKind=runbook`))
      .json;
    expect(unsaved.agents).toHaveLength(4);
    expect(unsaved.agents[0].delta).toEqual({ upFront: 0, onDemand: 0, complete: false });
    expect(
      (await h.api(user, 'GET', `/api/v1/roles/${dev}/join-preview?itemKind=rule&itemId=999999`))
        .status,
    ).toBe(404);
    expect((await h.api(user, 'GET', `/api/v1/roles/${dev}/join-preview`)).status).toBe(400);
  });
});

describe('the rules and runbooks an agent gets', () => {
  // High tier (the rule that decides what an agent is sent). Bug caught: an agent detail whose
  // groups, flags, also-roles or totals disagree with who actually gets an item: an excluded rule
  // counted, a rule in two roles counted twice or shown in the wrong group, an unmeasured count
  // read as zero, or a hand-attached rule hidden. Also the agent list's prompt total against the
  // GET's: a list that totals the prompt another way than the breakdown does, or per agent.
  test("the agent's detail groups every item by why it is there, and totals each once", async () => {
    const user = await h.newUser();
    await h.newAccount(user);
    const [qa, dev, ops] = [
      await role(user, 'qa'),
      await role(user, 'Dev'),
      await role(user, 'Ops'),
    ];
    const both = await rule(user, 'Both', { roleIds: [qa, dev] });
    const qaOnly = await rule(user, 'QA only', { roleIds: [qa], trigger: { by: 'RELEVANCE' } });
    const hand = await rule(user, 'Hand', { trigger: { by: 'GLOB', globs: ['*.ts'] } });
    const excluded = await rule(user, 'Excl', { roleIds: [dev] });
    const free = await rule(user, 'Free');
    const other = await rule(user, 'Other', { roleIds: [ops] });
    for (const [id, tokens] of [
      [both, 10],
      [qaOnly, 5],
      [hand, 7],
      [excluded, 3],
      [other, 2],
    ] as const) {
      await setTokens('rules', id, tokens);
    }
    const book = await runbook(user, 'Book', { roleIds: [qa] });
    await setTokens('runbooks', book, 4);
    const worker = await agent(user, 'Worker', {
      roleIds: [qa, dev],
      ruleIds: [hand],
      excludedRuleIds: [excluded],
    });

    const detail = await getAgent(user, worker);
    expect(detail.roles.map((r: Json) => r.name)).toEqual(['Dev', 'qa']);
    const shape = (groups: Array<Json>): Array<unknown> =>
      groups.map((group) => [
        group.kind,
        group.role?.name ?? null,
        group.items.map((i: Json) => [i.name, i.attached, i.byHand, i.excluded, i.alsoRoleIds]),
      ]);
    expect(shape(detail.rules.groups)).toEqual([
      [
        'via',
        'Dev',
        [
          ['Both', true, false, false, [qa]],
          ['Excl', false, false, true, []],
        ],
      ],
      ['via', 'qa', [['QA only', true, false, false, []]]],
      ['hand', null, [['Hand', true, true, false, []]]],
      ['available', 'Ops', [['Other', false, false, false, []]]],
      ['available', null, [['Free', false, false, false, []]]],
    ]);
    expect(detail.rules.attachedCount).toBe(3);
    expect(detail.rules.totals).toEqual({ upFront: 10, onDemand: 12, complete: true });
    expect(shape(detail.runbooks.groups)).toEqual([
      ['via', 'Dev', []],
      ['via', 'qa', [['Book', true, false, false, []]]],
    ]);
    expect(detail.runbooks.totals).toEqual({ upFront: 4, onDemand: 0, complete: true });

    // the list carries each agent's prompt total, the one the GET's breakdown ends on
    const { sequelize } = await import('../database/models');
    await sequelize.query(`UPDATE "agents" SET "definitionTokens" = 6 WHERE "id" = ${worker}`);
    const bare = await agent(user, 'Bare');
    const listed = async (id: number): Promise<Json> =>
      ((await h.api(user, 'GET', '/api/v1/agents')).json as Array<Json>).find((r) => r.id === id);
    // every agent has hub tools now (share_image), so its Tools item has a stored count to measure
    const { measureAgent } = await import('../modules/library/tokenCounts');
    await measureAgent(worker);
    const measured = await getAgent(user, worker);
    expect(measured.contextBreakdown.complete).toBe(true);
    expect(await listed(worker)).toMatchObject({
      live: false,
      promptTokens: measured.contextBreakdown.upFrontTokens,
      promptComplete: true,
    });
    expect(measured.promptTokens).toBe(measured.contextBreakdown.upFrontTokens);
    expect((await listed(bare)).promptTokens).toBe(
      (await getAgent(user, bare)).contextBreakdown.upFrontTokens,
    );

    // a count not measured yet is incomplete, never zero
    await setTokens('rules', both, null);
    const pending = await getAgent(user, worker);
    expect(pending.rules.totals).toEqual({ upFront: 0, onDemand: 12, complete: false });
    expect(await listed(worker)).toMatchObject({
      promptTokens: pending.contextBreakdown.upFrontTokens,
      promptComplete: false,
    });
    expect(free).toBeGreaterThan(0);
  });

  // High tier (what an agent is sent). Bug caught: a turn built from the hand-attached items alone,
  // so a role has no effect on the agent, or that still sends a rule the agent excluded.
  test('a turn is built from hand-attached items plus what the roles bring, minus exclusions', async () => {
    const user = await h.newUser();
    const dev = await role(user, 'Dev');
    const viaRole = await rule(user, 'Via role', { roleIds: [dev] });
    const hand = await rule(user, 'By hand');
    const excluded = await rule(user, 'Excluded', { roleIds: [dev] });
    await rule(user, 'Unrelated');
    const book = await runbook(user, 'Book', { roleIds: [dev] });
    const worker = await agent(user, 'Worker', {
      roleIds: [dev],
      ruleIds: [hand],
      excludedRuleIds: [excluded],
    });

    const { loadContextRows } = await import('../modules/claude/context/loadContext');
    const { rules, runbooks } = unwrapNote(
      await loadContextRows((await h.api(user, 'GET', `/api/v1/agents/${worker}`)).json, null),
    );
    expect(rules.map((r) => r.id).sort()).toEqual([viaRole, hand].sort());
    expect(runbooks.map((r) => r.id)).toEqual([book]);
  });

  // High tier (what an agent is sent, read the other way round). Bug caught: a rule's "used by"
  // list or the list row's agentCount counting only hand attachments, or counting an agent that
  // excluded the rule, so the panel and the sidebar disagree with what the turn is built from.
  test('a rule lists the agents that get it, by hand or by role and not excluded, and the count agrees', async () => {
    const user = await h.newUser();
    const dev = await role(user, 'Dev');
    const shared = await rule(user, 'Shared', { roleIds: [dev] });
    const [byHand, byRole, excluded] = [
      await agent(user, 'A hand', { ruleIds: [shared] }),
      await agent(user, 'B role', { roleIds: [dev] }),
      await agent(user, 'C excluded', { roleIds: [dev], excludedRuleIds: [shared] }),
    ];

    const listed = await h.api(user, 'GET', `/api/v1/rules/${shared}/agents`);
    expect(listed.status).toBe(200);
    expect(listed.json).toEqual([
      { id: byHand, name: 'A hand', byHand: true, viaRoles: [] },
      { id: byRole, name: 'B role', byHand: false, viaRoles: [{ id: dev, name: 'Dev' }] },
    ]);
    const row = (await h.api(user, 'GET', '/api/v1/rules')).json.find(
      (item: Json) => item.id === shared,
    );
    expect(row.agentCount).toBe(2);

    // the turn context's own resolver reaches the same agents
    const { effectiveRuleIds } = await import('../modules/library/agentLibrary');
    for (const id of [byHand, byRole, excluded]) {
      const view = (await getAgent(user, id)) as Json;
      const gets = (await effectiveRuleIds(view)).includes(shared);
      expect(listed.json.some((entry: Json) => entry.id === id)).toBe(gets);
    }
  });
});

describe('bulk edit of agents', () => {
  const bulk = async (user: number, agentIds: Array<number>, changes: object, path = 'bulk') =>
    h.api(user, path === 'bulk' ? 'PUT' : 'POST', `/api/v1/agents/${path}`, { agentIds, changes });

  // High tier (data integrity). Bug caught: a review that disagrees with the save, a save that
  // writes anything for an agent a change does not touch (updatedAt moves), an untick that
  // detaches a rule a role still brings, a second identical request that changes something, and a
  // preview that writes.
  test('review and save apply the same changes, an untick under a role excludes, and a repeat does nothing', async () => {
    const user = await h.newUser();
    const qa = await role(user, 'QA');
    const item = await rule(user, 'Item', { roleIds: [qa] });
    await setTokens('rules', item, 10);
    const first = await agent(user, 'First', { tools: ['Read'] });
    const second = await agent(user, 'Second', { roleIds: [qa] });
    const changes = {
      defaultEffort: 'high',
      roles: { add: [qa] },
      rules: { remove: [item] },
      tools: { add: ['Grep'] },
    };

    const preview = (await bulk(user, [first, second], changes, 'bulk/preview')).json;
    expect(preview.agents.map((entry: Json) => entry.agent.name)).toEqual(['First', 'Second']);
    expect(preview.agents[0].changes).toEqual([
      { kind: 'role', change: 'gain', id: qa, name: 'QA' },
      { kind: 'tool', change: 'gain', name: 'Grep' },
      { kind: 'setting', field: 'defaultEffort', from: 'low', to: 'high' },
    ]);
    expect(preview.agents[0].delta).toEqual({ upFront: 0, onDemand: 0, complete: true });
    expect(preview.agents[1].changes).toEqual([
      {
        kind: 'rule',
        change: 'lose',
        id: item,
        name: 'Item',
        tokens: 10,
        trigger: 'ALWAYS',
        viaRole: { id: qa, name: 'QA' },
      },
      { kind: 'tool', change: 'gain', name: 'Grep' },
      { kind: 'setting', field: 'defaultEffort', from: 'low', to: 'high' },
    ]);
    expect(preview.agents[1].delta).toEqual({ upFront: -10, onDemand: 0, complete: true });
    expect((await getAgent(user, first)).roleIds).toEqual([]);

    const saved = await bulk(user, [first, second], changes);
    expect(saved.status).toBe(200);
    const [one, two] = saved.json.agents as Array<Json>;
    expect(one).toMatchObject({
      id: first,
      roleIds: [qa],
      excludedRuleIds: [item],
      ruleIds: [],
      tools: ['Grep', 'Read'],
      defaultEffort: 'high',
    });
    expect(two).toMatchObject({
      id: second,
      roleIds: [qa],
      excludedRuleIds: [item],
      defaultEffort: 'high',
    });
    expect((await getAgent(user, second)).rules.attachedCount).toBe(0);

    const { measurementsSettled } = await import('../modules/claude/context/contextConstants');
    await measurementsSettled();
    const again = await bulk(user, [first, second], changes);
    const withoutPromptTotals = (rows: Array<Json>): Array<Json> =>
      rows.map(({ promptTokens: _tokens, promptComplete: _complete, ...rest }) => rest);
    expect(withoutPromptTotals(again.json.agents)).toEqual(withoutPromptTotals(saved.json.agents));

    const lift = await bulk(user, [first], { rules: { add: [item] } });
    expect(lift.json.agents[0]).toMatchObject({ ruleIds: [item], excludedRuleIds: [] });
  });

  // High tier (data integrity). Bug caught: a bulk add of a rule an agent already gets through a
  // role writes a hand link while the review says "No change", so the save does what it never showed.
  test('adding a rule an agent already gets through a role is reviewed as attached by hand, once', async () => {
    const user = await h.newUser();
    const qa = await role(user, 'QA');
    const item = await rule(user, 'Item', { roleIds: [qa] });
    await setTokens('rules', item, 10);
    const viaRole = await agent(user, 'Via role', { roleIds: [qa] });
    const changes = { rules: { add: [item] } };

    const preview = (await bulk(user, [viaRole], changes, 'bulk/preview')).json;
    expect(preview.agents[0].changes).toEqual([
      {
        kind: 'rule',
        change: 'hand',
        id: item,
        name: 'Item',
        tokens: 10,
        trigger: 'ALWAYS',
        viaRole: { id: qa, name: 'QA' },
      },
    ]);
    expect(preview.agents[0].delta).toEqual({ upFront: 0, onDemand: 0, complete: true });

    expect((await bulk(user, [viaRole], changes)).json.agents[0]).toMatchObject({
      ruleIds: [item],
    });
    const again = (await bulk(user, [viaRole], changes, 'bulk/preview')).json;
    expect(again.agents[0].changes).toEqual([]);
  });

  // High tier (authorization, data integrity). Bug caught: a bulk request that writes the caller's
  // own agents before it notices one of the ids is another user's, or that accepts another user's
  // role, rule, runbook or project id inside the changes.
  test("another user's agent, role, rule, runbook or project in the request is a 404 and nothing is written", async () => {
    const a = await h.newUser();
    const b = await h.newUser();
    const theirAgent = await agent(a, 'Theirs');
    const theirRole = await role(a, 'Theirs');
    const theirRule = await rule(a, 'Theirs');
    const theirRunbook = await runbook(a, 'Theirs');
    const theirProject = (await create(a, 'projects', { name: 'Theirs' })).id as number;
    const mine = await agent(b, 'Mine');

    const attempts: Array<[Array<number>, object]> = [
      [[mine, theirAgent], { defaultEffort: 'high' }],
      [[mine], { roles: { add: [theirRole] }, defaultEffort: 'high' }],
      [[mine], { rules: { add: [theirRule] }, defaultEffort: 'high' }],
      [[mine], { runbooks: { remove: [theirRunbook] }, defaultEffort: 'high' }],
      [[mine], { projects: { add: [theirProject] }, defaultEffort: 'high' }],
      [[mine, 999_999], { defaultEffort: 'high' }],
    ];
    for (const [ids, changes] of attempts) {
      expect((await bulk(b, ids, changes)).status).toBe(404);
      expect((await bulk(b, ids, changes, 'bulk/preview')).status).toBe(404);
    }
    const unchanged = await getAgent(b, mine);
    expect(unchanged.defaultEffort).toBe('low');
    expect(unchanged.roleIds).toEqual([]);
    expect((await getAgent(a, theirAgent)).defaultEffort).toBe('low');
  });

  // High tier (the all-or-nothing transaction, Patrick's decision). Bug caught: a save that applies
  // the agents before the failing one and leaves them changed, so a failed request is a partly
  // applied one the user cannot tell from the review. The failure is the database's own: a trigger
  // refuses the second agent's role link.
  test('a failure part-way through leaves every agent as it was, and the same request then succeeds', async () => {
    const user = await h.newUser();
    const dev = await role(user, 'Dev');
    const first = await agent(user, 'First');
    const second = await agent(user, 'Second');
    const { sequelize } = await import('../database/models');
    await sequelize.query(
      `CREATE FUNCTION refuse_second() RETURNS trigger AS $$
       BEGIN RAISE EXCEPTION 'refused'; END; $$ LANGUAGE plpgsql`,
    );
    await sequelize.query(
      `CREATE TRIGGER refuse_second BEFORE INSERT ON "agentRoles"
       FOR EACH ROW WHEN (NEW."agentId" = ${second}) EXECUTE FUNCTION refuse_second()`,
    );
    const changes = { roles: { add: [dev] }, defaultEffort: 'high', tools: { add: ['Grep'] } };
    try {
      const failed = await bulk(user, [first, second], changes);
      expect(failed.status).toBe(500);
      for (const id of [first, second]) {
        const unchanged = await getAgent(user, id);
        expect(unchanged).toMatchObject({ roleIds: [], defaultEffort: 'low', tools: [] });
      }
    } finally {
      await sequelize.query(`DROP TRIGGER refuse_second ON "agentRoles"`);
      await sequelize.query(`DROP FUNCTION refuse_second()`);
    }
    const retried = await bulk(user, [first, second], changes);
    expect(retried.status).toBe(200);
    expect((retried.json.agents as Array<Json>).map((a) => a.roleIds)).toEqual([[dev], [dev]]);
  });

  // High tier (untrusted input). Bug caught: a bulk body with no agents, more than 100, or no
  // change, reaching the transaction.
  test('refuses no agents, more than 100, and no change', async () => {
    const user = await h.newUser();
    const mine = await agent(user, 'Mine');
    expect((await bulk(user, [], { defaultEffort: 'high' })).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => i + 1);
    expect((await bulk(user, many, { defaultEffort: 'high' })).status).toBe(400);
    expect((await bulk(user, [mine], {})).status).toBe(400);
    expect((await bulk(user, [mine], { roles: { add: [1], remove: [1] } })).status).toBe(400);
  });
});

// Rules and runbooks bulk-edit their roles only. One body and one implementation serve both kinds,
// so every test runs against both paths.
const itemKinds = [
  ['rules', 'rules', rule],
  ['runbooks', 'runbooks', runbook],
] as const;

describe.each(itemKinds)('bulk edit of the roles of %s', (_name, path, make) => {
  const bulk = async (user: number, ids: Array<number>, roles: object, suffix = '') =>
    h.api(user, suffix === '' ? 'PUT' : 'POST', `/api/v1/${path}/bulk${suffix}`, { ids, roles });
  const table = path;

  // High tier (data integrity). Bug caught: a review that disagrees with the save (wrong agents or
  // tokens joined), a save that returns anything but the full updated rows, a preview that writes,
  // a second identical request that changes something, or a changed row never pushed to the
  // owner's open clients.
  test('review and save agree, the save returns the full rows and pushes them, and a repeat does nothing', async () => {
    const user = await h.newUser();
    const [dev, qa] = [await role(user, 'Dev'), await role(user, 'QA')];
    const first = await make(user, 'First', { roleIds: [qa] });
    const second = await make(user, 'Second');
    await setTokens(table, first, 10);
    await setTokens(table, second, 20);
    const withDev = await agent(user, 'With dev', { roleIds: [dev] });
    await agent(user, 'With both', { roleIds: [dev, qa] });
    await agent(user, 'With none');
    const socket = h.connect(user);
    await socket.opened;
    const roles = { add: [dev], remove: [qa] };

    const preview = (await bulk(user, [first, second], roles, '/preview')).json;
    expect(preview.items.map((entry: Json) => entry.item.name)).toEqual(['First', 'Second']);
    const joined = (entry: Json, change: string): Array<Json> =>
      entry.changes
        .filter((c: Json) => c.change === change)
        .flatMap((c: Json) => c.agents.map((a: Json) => [a.agent.name, a.delta.upFront]));
    // First: Dev joins "With dev" (the only agent that gets it newly), QA leaving costs nobody
    // who keeps it through Dev ("With both"); Second: Dev joins both Dev agents
    expect(joined(preview.items[0], 'gain')).toEqual([['With dev', 10]]);
    expect(joined(preview.items[0], 'lose')).toEqual([]);
    expect(joined(preview.items[1], 'gain')).toEqual([
      ['With dev', 20],
      ['With both', 20],
    ]);
    expect((await h.api(user, 'GET', `/api/v1/${path}/${first}`)).json.roleIds).toEqual([qa]);

    const saved = await bulk(user, [first, second], roles);
    expect(saved.status).toBe(200);
    const rows = saved.json[path] as Array<Json>;
    expect(rows.map((row) => [row.id, row.roleIds])).toEqual([
      [first, [dev]],
      [second, [dev]],
    ]);
    expect(rows[0]).toMatchObject({ name: 'First', agentCount: 2 });
    expect(rows[1]?.agentCount).toBe(2);
    const kind = path === 'rules' ? 'rule' : 'runbook';
    const pushed = await socket.next(
      (m: Json) => m.type === 'rowUpdated' && m.kind === kind && m.row.id === second,
    );
    expect(pushed.row.roleIds).toEqual([dev]);
    // an agent whose prompt grew is pushed with it
    await socket.next(
      (m: Json) => m.type === 'rowUpdated' && m.kind === 'agent' && m.row.id === withDev,
    );
    await socket.close();

    const again = await bulk(user, [first, second], roles);
    expect(again.json).toEqual(saved.json);
    const after = (await bulk(user, [first, second], roles, '/preview')).json;
    expect(after.items.map((entry: Json) => entry.changes)).toEqual([[], []]);
  });

  // High tier (the all-or-nothing transaction, Patrick's decision; authorization). Bug caught: a
  // save that applies the items before the bad one and leaves them changed, or that accepts
  // another user's item or role, or a deleted one, inside a request.
  test('one bad id, in the items or the roles, is a 404 and nothing is written', async () => {
    const a = await h.newUser();
    const b = await h.newUser();
    const theirItem = await make(a, 'Theirs');
    const theirRole = await role(a, 'Theirs');
    const myRole = await role(b, 'Mine');
    const mine = await make(b, 'Mine');

    const attempts: Array<[Array<number>, object]> = [
      [[mine, theirItem], { add: [myRole] }],
      [[mine, 999_999], { add: [myRole] }],
      [[mine], { add: [myRole, theirRole] }],
      [[mine], { remove: [999_999], add: [myRole] }],
    ];
    for (const [ids, roles] of attempts) {
      expect((await bulk(b, ids, roles)).status).toBe(404);
      expect((await bulk(b, ids, roles, '/preview')).status).toBe(404);
    }
    expect((await h.api(b, 'GET', `/api/v1/${path}/${mine}`)).json.roleIds).toEqual([]);
    expect((await h.api(a, 'GET', `/api/v1/${path}/${theirItem}`)).json.roleIds).toEqual([]);
  });

  // High tier (the all-or-nothing transaction). Bug caught: a failure part-way through the writes
  // leaves the items before it changed, so a failed request is a partly applied one. The failure
  // is the database's own: a trigger refuses the second item's role link.
  test('a failure part-way through leaves every item as it was, and the same request then succeeds', async () => {
    const user = await h.newUser();
    const dev = await role(user, 'Dev');
    const first = await make(user, 'First');
    const second = await make(user, 'Second');
    const { sequelize } = await import('../database/models');
    const link = path === 'rules' ? 'ruleRoles' : 'runbookRoles';
    const column = path === 'rules' ? 'ruleId' : 'runbookId';
    await sequelize.query(
      `CREATE FUNCTION refuse_${link}() RETURNS trigger AS $$
       BEGIN RAISE EXCEPTION 'refused'; END; $$ LANGUAGE plpgsql`,
    );
    await sequelize.query(
      `CREATE TRIGGER refuse_${link} BEFORE INSERT ON "${link}"
       FOR EACH ROW WHEN (NEW."${column}" = ${second}) EXECUTE FUNCTION refuse_${link}()`,
    );
    try {
      expect((await bulk(user, [first, second], { add: [dev] })).status).toBe(500);
      for (const id of [first, second]) {
        expect((await h.api(user, 'GET', `/api/v1/${path}/${id}`)).json.roleIds).toEqual([]);
      }
    } finally {
      await sequelize.query(`DROP TRIGGER refuse_${link} ON "${link}"`);
      await sequelize.query(`DROP FUNCTION refuse_${link}()`);
    }
    const retried = await bulk(user, [first, second], { add: [dev] });
    expect(retried.status).toBe(200);
    expect((retried.json[path] as Array<Json>).map((row) => row.roleIds)).toEqual([[dev], [dev]]);
  });

  // High tier (untrusted input). Bug caught: a body with no items, more than 100, no change, or
  // the same role on both sides, reaching the transaction.
  test('refuses no items, more than 100, no change, and a role added and removed at once', async () => {
    const user = await h.newUser();
    const mine = await make(user, 'Mine');
    expect((await bulk(user, [], { add: [1] })).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => i + 1);
    expect((await bulk(user, many, { add: [1] })).status).toBe(400);
    expect((await bulk(user, [mine], {})).status).toBe(400);
    expect((await bulk(user, [mine], { add: [1], remove: [1] })).status).toBe(400);
  });
});

describe("an agent's description", () => {
  const put = async (
    user: number,
    id: number,
    extra: object,
  ): Promise<Awaited<ReturnType<typeof h.api>>> =>
    h.api(user, 'PUT', `/api/v1/agents/${id}`, {
      ...agentBody('Described'),
      roleIds: [],
      ruleIds: [],
      runbookIds: [],
      projectIds: [],
      excludedRuleIds: [],
      excludedRunbookIds: [],
      ...extra,
    });

  // Medium tier (an endpoint and the error a caller handles differently). Bug caught: a description
  // lost by a save path (an update that leaves it out clearing it, a bulk save overwriting it), kept
  // untrimmed or across lines (rules and runbooks hold one trimmed line), or missing from the list
  // and the GET that a client reads it from.
  test('round-trips through create, update, the list and the GET, as one trimmed line, and a bulk save leaves it', async () => {
    const user = await h.newUser();
    const id = await agent(user, 'Described', { description: '  Runs one phase  ' });
    const listed = async (): Promise<Json> =>
      ((await h.api(user, 'GET', '/api/v1/agents')).json as Array<Json>).find((r) => r.id === id);
    expect((await getAgent(user, id)).description).toBe('Runs one phase');
    expect((await listed()).description).toBe('Runs one phase');
    expect(
      (await agent(user, 'Bare').then(async (other) => getAgent(user, other))).description,
    ).toBeNull();

    expect((await put(user, id, { description: 'Reviews a diff' })).json.description).toBe(
      'Reviews a diff',
    );
    // left out, an update keeps it; null clears it
    expect((await put(user, id, { name: 'Renamed' })).json.description).toBe('Reviews a diff');
    expect((await put(user, id, { description: 'Reviews a diff' })).status).toBe(200);
    expect((await put(user, id, { description: 'two\nlines' })).status).toBe(400);
    expect((await put(user, id, { description: '   ' })).status).toBe(400);
    expect((await put(user, id, { description: 'x'.repeat(256) })).status).toBe(400);

    const bulk = await h.api(user, 'PUT', '/api/v1/agents/bulk', {
      agentIds: [id],
      changes: { defaultEffort: 'high' },
    });
    expect(bulk.json.agents[0]).toMatchObject({
      description: 'Reviews a diff',
      defaultEffort: 'high',
    });
    expect((await put(user, id, { description: null })).json.description).toBeNull();
    expect((await listed()).description).toBeNull();
  });
});

describe('the tool catalog', () => {
  // Medium tier (an endpoint). Bug caught: a tool the hub offers missing from the picker or listed
  // in two groups, or a tool with no label or a label another tool already has.
  test('lists every tool the hub offers exactly once', async () => {
    const user = await h.newUser();
    const { alwaysOnHubTools, claudeTools, hubTools, libraryChangeHubTools, sshFeatureHubTools } =
      await import('../../shared/validation/Claude');
    const res = await h.api(user, 'GET', '/api/v1/tools');
    expect(res.status).toBe(200);
    const groups = res.json.groups as Array<Json>;
    const names = groups.flatMap((group) => group.tools.map((tool: Json) => tool.name as string));
    // every tool but the always-on ones, which every agent has and no one picks, the ssh tool,
    // which only the user's per-agent SSH access gives, and the library change tools, which an
    // agent has while it holds a library write or delete tool
    const offered = hubTools.filter(
      (name) =>
        !(alwaysOnHubTools as ReadonlyArray<string>).includes(name) &&
        !(sshFeatureHubTools as ReadonlyArray<string>).includes(name) &&
        !(libraryChangeHubTools as ReadonlyArray<string>).includes(name),
    );
    expect([...names].sort()).toEqual([...claudeTools, ...offered].sort());
    expect(groups.every((group) => group.tools.length > 0 && group.label !== '')).toBe(true);
    // two tools sharing a label would be indistinguishable rows in the picker
    const labels = groups.flatMap((group) => group.tools.map((tool: Json) => tool.label));
    expect(labels.every((label: unknown) => typeof label === 'string' && label !== '')).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

// A rule body as the endpoints take it, ALWAYS-triggered.
const ruleBody = (name: string): Record<string, unknown> => ({
  name,
  description: `About ${name}`,
  content: `Content of ${name}`,
  trigger: { by: 'ALWAYS' },
});

describe('project rules and runbooks', () => {
  // One user's library: two projects, global items the agent has by hand and one it does not, each
  // project's own items, and a project rule linked to the agent by hand behind the server's back,
  // as a race between two saves could leave it. The agent works in both projects.
  const w = {
    user: 0,
    here: 0,
    there: 0,
    role: 0,
    agent: {} as Json,
    ids: {} as Record<
      | 'globalAlways'
      | 'globalGlob'
      | 'globalRelevance'
      | 'unattached'
      | 'hereAlways'
      | 'hereGlob'
      | 'hereRelevance'
      | 'thereLinked'
      | 'globalBook'
      | 'hereBook',
      number
    >,
  };

  beforeAll(async () => {
    w.user = await h.newUser();
    w.here = await h.newProject(w.user, 'Here');
    w.there = await h.newProject(w.user, 'There');
    w.role = await h.newRole(w.user, 'Dev');
    const r = async (name: string, trigger: object, projectId?: number): Promise<number> =>
      h.newRule(w.user, {
        name,
        description: `When ${name}`,
        content: `Content of ${name}`,
        trigger,
        ...(projectId === undefined ? {} : { projectId }),
      });
    const b = async (name: string, projectId?: number): Promise<number> =>
      h.newRunbook(w.user, {
        name,
        description: `How ${name}`,
        content: `Body of ${name}`,
        ...(projectId === undefined ? {} : { projectId }),
      });
    const glob = { by: 'GLOB', globs: ['*.md'] };
    w.ids = {
      globalAlways: await r('Global always', { by: 'ALWAYS' }),
      globalGlob: await r('Global glob', glob),
      globalRelevance: await r('Global relevance', { by: 'RELEVANCE' }),
      unattached: await r('Unattached', { by: 'ALWAYS' }),
      hereAlways: await r('Here always', { by: 'ALWAYS' }, w.here),
      hereGlob: await r('Here glob', glob, w.here),
      hereRelevance: await r('Here relevance', { by: 'RELEVANCE' }, w.here),
      thereLinked: await r('There linked', { by: 'ALWAYS' }, w.there),
      globalBook: await b('Global book'),
      hereBook: await b('Here book', w.here),
    };
    const { ids } = w;
    const worker = await h.newAgent(w.user, {
      name: 'Worker',
      projectIds: [w.here, w.there],
      ruleIds: [ids.globalAlways, ids.globalGlob, ids.globalRelevance, ids.thereLinked],
      runbookIds: [ids.globalBook],
    });
    // an agent that excludes the unattached rule
    await h.newAgent(w.user, { name: 'Excluder', excludedRuleIds: [ids.unattached] });
    w.agent = await getAgent(w.user, worker);
  });

  // High tier (what a session is sent). Bug caught, one row per kind of session: a project item
  // reaching a session in another project or in none, missing from its own project's sessions
  // under any trigger, a global item the agent has attached lost once a session has a project, an
  // unattached global item reaching a session, or a project item a stray hand link sends into
  // another project's session.
  const sessions: Array<
    [
      where: string,
      project: () => number | null,
      reached: Record<'always' | 'glob' | 'relevance' | 'runbooks', Array<string>>,
    ]
  > = [
    [
      'in project Here',
      () => w.here,
      {
        always: ['Global always', 'Here always'],
        glob: ['Global glob', 'Here glob'],
        relevance: ['Global relevance', 'Here relevance'],
        runbooks: ['Global book', 'Here book'],
      },
    ],
    [
      'in project There',
      () => w.there,
      {
        always: ['Global always', 'There linked'],
        glob: ['Global glob'],
        relevance: ['Global relevance'],
        runbooks: ['Global book'],
      },
    ],
    [
      'with no project',
      () => null,
      {
        always: ['Global always'],
        glob: ['Global glob'],
        relevance: ['Global relevance'],
        runbooks: ['Global book'],
      },
    ],
  ];
  test.each(sessions)(
    'a session %s gets its project’s items, if any, and its agent’s global ones',
    async (_where, project, expected) => {
      const { loadContextRows, loadRelevanceRules } =
        await import('../modules/claude/context/loadContext');
      const { rules, runbooks } = unwrapNote(await loadContextRows(w.agent, project()));
      const names = (rows: Array<{ name: string }>): Array<string> =>
        rows.map((row) => row.name).sort();
      const triggered = (by: string): Array<string> =>
        names(rules.filter((row) => row.trigger.by === by));
      expect({
        always: triggered('ALWAYS'),
        glob: triggered('GLOB'),
        relevance: names(await loadRelevanceRules(w.agent, project())),
        runbooks: names(runbooks),
      }).toEqual(expected);
    },
  );

  // High tier (authorization). Bug caught: a rule or runbook created in, or moved to, another
  // user's project, which would put the creator's text into that user's sessions; or the database
  // key answering 500 where the ownership check answers 404.
  test('a rule or runbook cannot be put in another user’s project', async () => {
    const intruder = await h.newUser();
    for (const path of ['rules', 'runbooks']) {
      const body = {
        name: 'Planted',
        description: 'd',
        content: 'c',
        trigger: { by: 'ALWAYS' },
        projectId: w.here,
      };
      expect((await h.api(intruder, 'POST', `/api/v1/${path}`, body)).status).toBe(404);
      const own = await create(intruder, path, { ...body, projectId: null });
      const moved = await h.api(intruder, 'PUT', `/api/v1/${path}/${own.id}`, {
        ...body,
        roleIds: [],
      });
      expect([path, moved.status]).toEqual([path, 404]);
      expect((await h.api(intruder, 'GET', `/api/v1/${path}`)).json).toMatchObject([
        { id: own.id, projectId: null },
      ]);
    }
    expect((await h.api(w.user, 'GET', `/api/v1/rules?projectId=${w.here}`)).json).toHaveLength(3);
  });

  // High tier (data integrity: a project item is never attached). Bug caught, one row per write
  // path, each with its own check: a project item given roles, attached by hand, excluded, staged
  // by either bulk edit, or made out of an item an agent still has by hand or excludes, any of which
  // would leave a link the resolver ignores and the Library page shows as real. Seven cases past the
  // tripwire because each path is separate code a regression could drop on its own.
  const refusals: Array<
    [what: string, request: () => [method: string, path: string, body: object], message: string]
  > = [
    [
      'given roles when it is created',
      () => ['POST', 'rules', { ...ruleBody('Roled'), projectId: w.here, roleIds: [w.role] }],
      'A project rule takes no roles',
    ],
    [
      'attached to an agent by hand',
      () => ['POST', 'agents', agentBody('Attacher', { ruleIds: [w.ids.hereAlways] })],
      '"Here always" belongs to a project',
    ],
    [
      'excluded by an agent',
      () => ['POST', 'agents', agentBody('Excluding', { excludedRunbookIds: [w.ids.hereBook] })],
      '"Here book" belongs to a project',
    ],
    [
      'staged by a bulk edit of agents',
      () => [
        'PUT',
        'agents/bulk',
        { agentIds: [w.agent.id], changes: { rules: { add: [w.ids.hereGlob], remove: [] } } },
      ],
      '"Here glob" belongs to a project',
    ],
    [
      'given a role by a bulk edit of rules',
      () => [
        'PUT',
        'rules/bulk',
        { ids: [w.ids.hereAlways], roles: { add: [w.role], remove: [] } },
      ],
      'takes no roles',
    ],
    [
      'made from a rule an agent has by hand',
      () => [
        'PUT',
        `rules/${w.ids.globalAlways}`,
        { ...ruleBody('Global always'), roleIds: [], projectId: w.here },
      ],
      'Detach it from them first',
    ],
    [
      'made from a rule an agent excludes',
      () => [
        'PUT',
        `rules/${w.ids.unattached}`,
        { ...ruleBody('Unattached'), roleIds: [], projectId: w.here },
      ],
      'Detach it from them first',
    ],
  ];
  test.each(refusals)('a project item cannot be %s', async (_what, request, message) => {
    const [method, path, body] = request();
    const refused = await h.api(w.user, method, `/api/v1/${path}`, body);
    expect([refused.status, refused.json.error]).toEqual([409, expect.stringContaining(message)]);
    // nothing moved: the agent's links and the two global rules are as they were
    expect(await getAgent(w.user, w.agent.id)).toMatchObject({
      ruleIds: w.agent.ruleIds,
      excludedRuleIds: [],
    });
    const globals = (await h.api(w.user, 'GET', '/api/v1/rules?projectId=none')).json as Json;
    expect(globals.map((rule: Json) => rule.name).sort()).toEqual([
      'Global always',
      'Global glob',
      'Global relevance',
      'Unattached',
    ]);
  });
});

describe('a project rule or runbook over HTTP', () => {
  // Medium tier (an endpoint). Bug caught: projectId dropped on create or update, an update that
  // leaves it out clearing it, the list filter returning the wrong items, a project item's
  // agentCount not counting its project's agents, or a project's delete leaving its items behind.
  test('is created, listed by project, kept or cleared on update, and deleted with its project', async () => {
    const user = await h.newUser();
    const project = await h.newProject(user, 'Site');
    await h.newAgent(user, { name: 'Builder', projectIds: [project] });
    const made = await create(user, 'rules', { ...ruleBody('Site rule'), projectId: project });
    expect(made).toMatchObject({ projectId: project, roleIds: [], agentCount: 1 });
    const book = await create(user, 'runbooks', {
      name: 'Site book',
      description: 'd',
      content: 'c',
      projectId: project,
    });
    expect(book).toMatchObject({ projectId: project, agentCount: 1 });
    await create(user, 'rules', ruleBody('Everywhere'));

    const listed = async (query: string): Promise<Array<string>> =>
      ((await h.api(user, 'GET', `/api/v1/rules${query}`)).json as Array<Json>).map(
        (rule) => rule.name,
      );
    expect(await listed(`?projectId=${project}`)).toEqual(['Site rule']);
    expect(await listed('?projectId=none')).toEqual(['Everywhere']);
    expect(await listed('')).toEqual(['Everywhere', 'Site rule']);

    const put = async (body: object): Promise<Json> => {
      const res = await h.api(user, 'PUT', `/api/v1/rules/${made.id}`, {
        ...ruleBody('Site rule'),
        roleIds: [],
        ...body,
      });
      expect(res.status).toBe(200);
      return res.json;
    };
    expect(await put({ content: 'Edited' })).toMatchObject({
      projectId: project,
      content: 'Edited',
    });
    expect(await put({ projectId: null })).toMatchObject({ projectId: null, agentCount: 0 });
    expect(await put({ projectId: project })).toMatchObject({ projectId: project });

    expect((await h.api(user, 'DELETE', `/api/v1/projects/${project}`)).status).toBe(204);
    expect(await listed('')).toEqual(['Everywhere']);
    expect((await h.api(user, 'GET', '/api/v1/runbooks')).json).toEqual([]);
  });
});
