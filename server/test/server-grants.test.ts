import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { TaskStatus } from '../../shared/validation/Board';
import { serverTools } from '../../shared/validation/Claude';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The user's server grants (hostAccess/serverGrants.ts, serverCall.ts, transport/http/serverGrants.ts)
 * through the real app and database: who may grant what to whom, which tools a grant gives, and
 * when a call is refused. High tier (authorization); one test per way access could reach an agent
 * or outlive its grant: the REST routes (R5 and the one-call switch), the tools a grant derives
 * (R10), the per-call check (R1, R6 to R9, SSH off), and the tool list and write_agent (R2 to R4).
 * The servers feature is built apart, so its two answers (serverSeam.ts) are stood in here. Run
 * with the compose stack up: see harness.ts.
 */

// The servers the stand-in says each user owns, and each user's SSH switch.
const ownedServers = new Set<string>();
const sshOff = new Set<number>();

mock.module('../modules/hostAccess/serverSeam', () => ({
  ownServer: async (userId: number, serverId: number) =>
    Promise.resolve(ownedServers.has(`${userId}:${serverId}`)),
  sshSwitchOn: async (userId: number) => Promise.resolve(!sshOff.has(userId)),
}));

let harness: Harness;

beforeAll(async () => {
  harness = await startHarness({
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  // The modules the tests load on first use, loaded here so the first test is not charged for them.
  await Promise.all([
    import('../database/models'),
    import('../database/models/Task'),
    import('../database/models/BoardPlan'),
    import('../database/models/Session'),
    import('../database/models/LibraryChange'),
    import('../database/models/Agent'),
    import('../modules/sessions/hubHostAccess'),
    import('../modules/org/reach'),
    import('../modules/claude/tools'),
    import('../modules/library/changes'),
    import('../modules/library/changeKinds'),
  ]);
});

afterAll(async () => {
  await harness.stop();
});

beforeEach(() => {
  ownedServers.clear();
  sshOff.clear();
});

const SERVER = 11;
const OTHER_SERVER = 12;
const LIST = 'mcp__hub__server_list';
const OBSERVE = 'mcp__hub__server_observe';
const RUN = 'mcp__hub__server_run';

interface World {
  user: number;
  other: number;
  agent: number;
  otherAgent: number;
}

// A user with an agent and a server, and another user with the same: the server ids are each user's own.
const world = async (): Promise<World> => {
  const [user, other] = await Promise.all([harness.newUser(), harness.newUser()]);
  ownedServers.add(`${user}:${SERVER}`);
  ownedServers.add(`${other}:${OTHER_SERVER}`);
  const [agent, otherAgent] = await Promise.all([
    harness.newAgent(user, { name: 'Operator', tools: ['Read'] }),
    harness.newAgent(other, { name: 'Theirs', tools: ['Read'] }),
  ]);
  return { user, other, agent, otherAgent };
};

const grantsUrl = (agentId: number): string => `/api/v1/agents/${agentId}/server-grants`;

const grant = async (
  user: number,
  agentId: number,
  body: Record<string, unknown> = { serverId: SERVER, until: 'standing' },
) => harness.api(user, 'POST', grantsUrl(agentId), body);

// The call check as the server tools' op makes it: the refusal text, or what a granted call answers.
const call = async (
  user: number,
  agentId: number,
  tool: (typeof serverTools)[number],
  serverId: number | null = SERVER,
): Promise<string> => {
  const { hostAccessOps } = await import('../modules/sessions/hubHostAccess');
  return hostAccessOps({ userId: user, agentId, sessionId: crypto.randomUUID() })
    .serverAccess(tool, serverId)
    .then(
      () => 'ran',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
};

const grantedTools = async (user: number, agentId: number): Promise<Array<string>> => {
  const { grantedHubTools } = await import('../modules/org/reach');
  return (await grantedHubTools(user, agentId)).filter((name) =>
    (serverTools as ReadonlyArray<string>).includes(name),
  );
};

const newCard = async (userId: number, status = 'inProgress'): Promise<number> => {
  const { default: Task } = await import('../database/models/Task');
  return (await Task.create({ userId, title: 'A card', status } as never)).id;
};

const newPlan = async (userId: number, status: TaskStatus = 'queued'): Promise<number> => {
  const { default: BoardPlan } = await import('../database/models/BoardPlan');
  const projectId = await harness.newProject(userId, `project ${crypto.randomUUID()}`);
  return (await BoardPlan.create({ userId, projectId, title: 'A plan', status })).id;
};

const setStatus = async (table: 'tasks' | 'boardPlans', id: number, status: string) => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(`UPDATE "${table}" SET "status" = :status WHERE "id" = :id`, {
    replacements: { id, status },
  });
};

const storedLevel = async (grantId: number): Promise<string> => {
  const { sequelize } = await import('../database/models');
  const [row] = (await sequelize.query(`SELECT "level" FROM "serverGrants" WHERE "id" = :grantId`, {
    replacements: { grantId },
    type: 'SELECT',
  })) as Array<{ level: string }>;
  if (row === undefined) throw new Error(`grant ${grantId} is missing`);
  return row.level;
};

const NOT_BUILT = (tool: string): string =>
  `${tool.replace('mcp__hub__', '')} is not built yet in this hub, so it ran nothing.`;

describe('granting, switching and revoking over REST (R5)', () => {
  // High tier (authorization). Bug caught: the default level not observe; the flip changing the
  // timer, not returning the full row, or needing two calls; an hours grant not lasting its hours.
  test('a grant starts at observe and the level flips in one call, returning the full row', async () => {
    const scene = await world();
    const created = await grant(scene.user, scene.agent, {
      serverId: SERVER,
      until: 'hours',
      hours: 4,
    });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({
      agentId: scene.agent,
      serverId: SERVER,
      level: 'observe',
      until: 'hours',
      taskId: null,
      planId: null,
      revokedAt: null,
      status: 'active',
      inactiveReason: null,
    });
    const hours = (Date.parse(created.json.expiresAt) - Date.parse(created.json.createdAt)) / 3.6e6;
    expect(Math.round(hours * 100) / 100).toBe(4);

    const flipped = await harness.api(
      scene.user,
      'PATCH',
      `/api/v1/server-grants/${created.json.id}`,
      {
        level: 'admin',
      },
    );
    expect(flipped.status).toBe(200);
    expect(flipped.json).toEqual({ ...created.json, level: 'admin' });
    const back = await harness.api(
      scene.user,
      'PATCH',
      `/api/v1/server-grants/${created.json.id}`,
      {
        level: 'observe',
      },
    );
    expect(back.json).toEqual(created.json);
  });

  // High tier (authorization). Bug caught: a grant made for another user's agent or server, or from
  // a card or plan that is another user's; a grant, switch or revoke of another user's grant.
  test("another user's agent, server, grant, card and plan answer 404 and write nothing", async () => {
    const scene = await world();
    const created = await grant(scene.user, scene.agent);
    const theirCard = await newCard(scene.other);
    const theirPlan = await newPlan(scene.other);
    const refusals = [
      await grant(scene.other, scene.agent),
      await grant(scene.user, scene.otherAgent),
      await grant(scene.user, scene.agent, { serverId: OTHER_SERVER, until: 'standing' }),
      await grant(scene.user, scene.agent, { serverId: SERVER, until: 'card', taskId: theirCard }),
      await grant(scene.user, scene.agent, { serverId: SERVER, until: 'plan', planId: theirPlan }),
      await harness.api(scene.other, 'GET', grantsUrl(scene.agent)),
      await harness.api(scene.other, 'PATCH', `/api/v1/server-grants/${created.json.id}`, {
        level: 'admin',
      }),
      await harness.api(scene.other, 'DELETE', `/api/v1/server-grants/${created.json.id}`),
      await harness.api(scene.user, 'PATCH', '/api/v1/server-grants/999999', { level: 'admin' }),
    ];
    expect(refusals.map(({ status }) => status)).toEqual(Array(9).fill(404));
    expect((await harness.api(scene.user, 'GET', grantsUrl(scene.agent))).json).toEqual([
      created.json,
    ]);
  });

  // High tier (input at the boundary). Bug caught: an id past BIGINT or 2^53 reaching the database
  // as a 500, or as a silently different id; a grant tied to a card or plan that is already done or
  // cancelled stored though it is never active (the plan branch, or the cancelled status, of that
  // check missing).
  test('unsafe ids and a card or plan already done or cancelled are refused, storing nothing', async () => {
    const scene = await world();
    for (const serverId of [1e19, 2 ** 53, 1e300]) {
      expect((await grant(scene.user, scene.agent, { serverId, until: 'standing' })).status).toBe(
        400,
      );
    }
    expect(
      (await grant(scene.user, scene.agent, { serverId: SERVER, until: 'card', taskId: 1e19 }))
        .status,
    ).toBe(400);
    expect(
      (await grant(scene.user, scene.agent, { serverId: SERVER, until: 'plan', planId: 1e19 }))
        .status,
    ).toBe(400);
    const dead = [
      await grant(scene.user, scene.agent, {
        serverId: SERVER,
        until: 'card',
        taskId: await newCard(scene.user, 'done'),
      }),
      await grant(scene.user, scene.agent, {
        serverId: SERVER,
        until: 'card',
        taskId: await newCard(scene.user, 'cancelled'),
      }),
      await grant(scene.user, scene.agent, {
        serverId: SERVER,
        until: 'plan',
        planId: await newPlan(scene.user, 'done'),
      }),
      await grant(scene.user, scene.agent, {
        serverId: SERVER,
        until: 'plan',
        planId: await newPlan(scene.user, 'cancelled'),
      }),
    ];
    expect(dead.map(({ status }) => status)).toEqual([409, 409, 409, 409]);
    expect((await harness.api(scene.user, 'GET', grantsUrl(scene.agent))).json).toEqual([]);
  });

  // High tier (authorization). Bug caught: a second live grant for one pair; a revoked grant still
  // listed or switchable (the plan: a switch on a revoked grant answers 409), or a refused switch
  // leaving the new level behind.
  test('granting again replaces the live grant; a revoked grant is unlisted and unswitchable', async () => {
    const scene = await world();
    const first = await grant(scene.user, scene.agent);
    const again = await grant(scene.user, scene.agent, {
      serverId: SERVER,
      until: 'standing',
      level: 'admin',
    });
    expect(again.json.id).not.toBe(first.json.id);
    expect((await harness.api(scene.user, 'GET', grantsUrl(scene.agent))).json).toEqual([
      again.json,
    ]);

    const revoked = await harness.api(
      scene.user,
      'DELETE',
      `/api/v1/server-grants/${again.json.id}`,
    );
    expect(revoked.status).toBe(200);
    expect(revoked.json).toMatchObject({ id: again.json.id, status: 'revoked' });
    expect(revoked.json.revokedAt).not.toBeNull();
    expect((await harness.api(scene.user, 'GET', grantsUrl(scene.agent))).json).toEqual([]);
    expect(
      (
        await harness.api(scene.user, 'PATCH', `/api/v1/server-grants/${again.json.id}`, {
          level: 'observe',
        })
      ).status,
    ).toBe(409);
    // the refused switch rolled back: the revoked row still holds the level it was revoked at
    expect(await storedLevel(again.json.id)).toBe('admin');
  });
});

describe('the tools a grant gives (R10)', () => {
  // High tier (authorization). Bug caught: a server tool granted by the tool list or with no grant;
  // an observe grant giving server_run; an admin grant on one server not giving server_run at all;
  // tools left after a revoke or with the user's SSH switch off.
  test('observe gives list and observe, admin adds run, and nothing else gives any', async () => {
    const scene = await world();
    const { sequelize } = await import('../database/models');
    // a tool list that names the tools (stored before the rule, or by a direct write) grants nothing
    await sequelize.query(`UPDATE "agents" SET "tools" = :tools WHERE "id" = :id`, {
      replacements: { id: scene.agent, tools: `{Read,${LIST},${OBSERVE},${RUN}}` },
    });
    expect(await grantedTools(scene.user, scene.agent)).toEqual([]);

    const observe = await grant(scene.user, scene.agent);
    expect(await grantedTools(scene.user, scene.agent)).toEqual([LIST, OBSERVE]);
    const detail = await harness.api(scene.user, 'GET', `/api/v1/agents/${scene.agent}`);
    expect(detail.json.grantedHubTools.filter((name: string) => name.includes('server_'))).toEqual([
      LIST,
      OBSERVE,
    ]);

    await harness.api(scene.user, 'PATCH', `/api/v1/server-grants/${observe.json.id}`, {
      level: 'admin',
    });
    expect(await grantedTools(scene.user, scene.agent)).toEqual([LIST, OBSERVE, RUN]);

    sshOff.add(scene.user);
    expect(await grantedTools(scene.user, scene.agent)).toEqual([]);
    sshOff.clear();
    await harness.api(scene.user, 'DELETE', `/api/v1/server-grants/${observe.json.id}`);
    expect(await grantedTools(scene.user, scene.agent)).toEqual([]);
  });
});

describe('a server tool call (R1, R6 to R9)', () => {
  // High tier (authorization). Bug caught: a tool answering with no grant, for a server the grant
  // does not name, or another agent's grant; run allowed on an observe grant; a grant past its date
  // (no job needed), whose card or plan is done or cancelled, or that was revoked mid-run still
  // answering; a refusal that does not say why or when; SSH switched off not refusing every tool.
  test('no grant, the wrong server, the wrong level and a grant for another agent are refused', async () => {
    const scene = await world();
    const sibling = await harness.newAgent(scene.user, { name: 'Sibling', tools: ['Read'] });
    await grant(scene.user, sibling, { serverId: SERVER, until: 'standing', level: 'admin' });

    expect(await call(scene.user, scene.agent, LIST, null)).toBe(
      'server_list is refused, so it lists nothing: you have no active server grant. The owner grants an agent access to a server on its Tools tab.',
    );
    expect(await call(scene.user, scene.agent, OBSERVE)).toBe(
      `server_observe is refused, so it runs nothing: you have no grant for server ${SERVER}. The owner grants an agent access to a server on its Tools tab.`,
    );
    expect(await call(scene.user, scene.agent, RUN)).toContain('you have no grant for server');

    await grant(scene.user, scene.agent, { serverId: SERVER, until: 'standing' });
    expect(await call(scene.user, scene.agent, LIST, null)).toBe(NOT_BUILT(LIST));
    expect(await call(scene.user, scene.agent, OBSERVE)).toBe(NOT_BUILT(OBSERVE));
    expect(await call(scene.user, scene.agent, RUN)).toBe(
      `server_run is refused, so it runs nothing: your grant on server ${SERVER} is observe-only. The owner can switch it to admin on your Tools tab.`,
    );
    // another server of the user's, which the grant does not name
    ownedServers.add(`${scene.user}:13`);
    expect(await call(scene.user, scene.agent, OBSERVE, 13)).toContain(
      'you have no grant for server 13',
    );
    // no server named: refused, never decided by the agent's grant on some other server
    await grant(scene.user, scene.agent, { serverId: SERVER, until: 'standing', level: 'admin' });
    expect(await call(scene.user, scene.agent, RUN, null)).toBe(
      'server_run is refused, so it runs nothing: it names no server.',
    );
  });

  test('an hours grant past its date is refused naming when it ended, with no job running', async () => {
    const scene = await world();
    const made = await grant(scene.user, scene.agent, {
      serverId: SERVER,
      until: 'hours',
      hours: 2,
    });
    expect(await call(scene.user, scene.agent, OBSERVE)).toBe(NOT_BUILT(OBSERVE));
    const { sequelize } = await import('../database/models');
    const [[ended]] = (await sequelize.query(
      `UPDATE "serverGrants" SET "expiresAt" = now() - interval '1 minute' WHERE "id" = :id
       RETURNING "expiresAt"`,
      { replacements: { id: made.json.id } },
    )) as unknown as [[{ expiresAt: Date }]];
    expect(await call(scene.user, scene.agent, OBSERVE)).toBe(
      `server_observe is refused, so it runs nothing: the grant expired at ${ended.expiresAt.toISOString()}. The owner can grant access again on your Tools tab.`,
    );
    expect(await grantedTools(scene.user, scene.agent)).toEqual([]);
    const listed = await harness.api(scene.user, 'GET', grantsUrl(scene.agent));
    expect(listed.json[0]).toMatchObject({ status: 'expired' });
    // High tier. Bug caught: a 200 for switching the level of a grant that does nothing; a refused
    // switch must also leave the level as it was
    const switched = await harness.api(
      scene.user,
      'PATCH',
      `/api/v1/server-grants/${made.json.id}`,
      {
        level: 'admin',
      },
    );
    expect(switched.status).toBe(409);
    expect((await harness.api(scene.user, 'GET', grantsUrl(scene.agent))).json[0]).toMatchObject({
      level: 'observe',
    });
  });

  test.each([
    ['card', 'done'],
    ['card', 'cancelled'],
    ['plan', 'done'],
    ['plan', 'cancelled'],
  ] as const)(
    'a grant until a %s is refused once it is %s, and stays so when reopened',
    async (kind, status) => {
      const scene = await world();
      const id = kind === 'card' ? await newCard(scene.user) : await newPlan(scene.user);
      const made = await grant(
        scene.user,
        scene.agent,
        kind === 'card'
          ? { serverId: SERVER, until: 'card', taskId: id }
          : { serverId: SERVER, until: 'plan', planId: id },
      );
      expect(made.status).toBe(201);
      expect(made.json.tiedStatus).toBe(kind === 'card' ? 'inProgress' : 'queued');
      expect(await call(scene.user, scene.agent, OBSERVE)).toBe(NOT_BUILT(OBSERVE));
      await setStatus(kind === 'card' ? 'tasks' : 'boardPlans', id, status);
      expect(await call(scene.user, scene.agent, OBSERVE)).toBe(
        `server_observe is refused, so it runs nothing: the grant ended: its ${kind} #${id} is ${status}. The owner can grant access again on your Tools tab.`,
      );
      expect(await grantedTools(scene.user, scene.agent)).toEqual([]);
      // a lead agent's board move (or the owner's) taking it back out of done does not revive access
      await setStatus(kind === 'card' ? 'tasks' : 'boardPlans', id, 'inProgress');
      expect(await call(scene.user, scene.agent, OBSERVE)).toContain(
        `when its ${kind} #${id} was ${status}; reopening it does not bring the grant back`,
      );
      expect(await grantedTools(scene.user, scene.agent)).toEqual([]);
      // High tier. Bug caught: a level switch on an ended grant answering 200, or leaving the new level
      const switched = await harness.api(
        scene.user,
        'PATCH',
        `/api/v1/server-grants/${made.json.id}`,
        {
          level: 'admin',
        },
      );
      expect(switched.status).toBe(409);
      expect(await storedLevel(made.json.id)).toBe('observe');
    },
  );

  test('a revoked grant refuses the next call of a run already going', async () => {
    const scene = await world();
    const made = await grant(scene.user, scene.agent, {
      serverId: SERVER,
      until: 'standing',
      level: 'admin',
    });
    expect(await call(scene.user, scene.agent, RUN)).toBe(NOT_BUILT(RUN));
    const revoked = await harness.api(
      scene.user,
      'DELETE',
      `/api/v1/server-grants/${made.json.id}`,
    );
    expect(await call(scene.user, scene.agent, RUN)).toBe(
      `server_run is refused, so it runs nothing: the grant was revoked at ${revoked.json.revokedAt}. The owner can grant access again on your Tools tab.`,
    );
    // a new grant for the pair is not held back by the revoked one
    await grant(scene.user, scene.agent, { serverId: SERVER, until: 'standing' });
    expect(await call(scene.user, scene.agent, OBSERVE)).toBe(NOT_BUILT(OBSERVE));
  });

  test('with the user SSH switch off every server tool is refused', async () => {
    const scene = await world();
    await grant(scene.user, scene.agent, { serverId: SERVER, until: 'standing', level: 'admin' });
    sshOff.add(scene.user);
    for (const tool of serverTools) {
      expect(await call(scene.user, scene.agent, tool, tool === LIST ? null : SERVER)).toContain(
        'SSH access is switched off for your user',
      );
    }
    sshOff.clear();
    expect(await call(scene.user, scene.agent, RUN)).toBe(NOT_BUILT(RUN));
  });

  // High tier. Bug caught: the stub registered to a tool name the model sees whose handler throws,
  // or whose answer is not a refusal the agent can read.
  test('the registered handler answers a refusal as text, never a throw', async () => {
    const scene = await world();
    const { hubToolsFor } = await import('../modules/claude/tools');
    const { hostAccessOps } = await import('../modules/sessions/hubHostAccess');
    const ops = hostAccessOps({
      userId: scene.user,
      agentId: scene.agent,
      sessionId: crypto.randomUUID(),
    });
    const set = hubToolsFor([OBSERVE], ops as never, { toolTimeoutMs: 1000, waitMs: 1000 });
    const signal = new AbortController().signal;
    const refused = (await set.tools[0]?.handler({ serverId: SERVER }, { signal })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain('you have no grant for server');
    await grant(scene.user, scene.agent);
    const granted = (await set.tools[0]?.handler(
      { serverId: SERVER },
      { signal },
    )) as typeof refused;
    expect(granted.isError).toBe(true);
    expect(granted.content[0]?.text).toBe(
      'Server access refused: server_observe is not built yet in this hub, so it ran nothing.',
    );
  });
});

describe('server tools named in a tool list or a request (R2 to R4)', () => {
  const proposer = async (scene: World) =>
    harness.newAgent(scene.user, { name: 'Boss', tools: ['mcp__hub__write_agent'] });

  const propose = async (
    scene: World,
    agentId: number,
    targetId: number | null,
    fields: Record<string, unknown>,
  ) => {
    const { proposeChange } = await import('../modules/library/changes');
    const { default: Session } = await import('../database/models/Session');
    const sessionId = crypto.randomUUID();
    await Session.create({
      id: sessionId,
      accountId: await harness.newAccount(scene.user),
      userId: scene.user,
      agentId,
    });
    return proposeChange({ userId: scene.user, agentId, sessionId }, {
      kind: 'agent',
      targetId,
      reason: 'a reason',
      fields,
    } as never);
  };

  const whyRefused = async (work: () => Promise<unknown>): Promise<string> => {
    try {
      await work();
      return 'accepted';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  const REFUSED = (tool: string): string =>
    `${tool} cannot be in a tool list: server tools come from the user's per-server grants on the agent's Tools tab, which an agent's request cannot change`;

  const pendingCount = async (userId: number): Promise<number> => {
    const { default: LibraryChange } = await import('../database/models/LibraryChange');
    return LibraryChange.count({ where: { userId, status: 'pending' } });
  };

  const body = (name: string, tools: Array<string>) => ({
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

  // High tier (authorization). Bug caught: a server tool name stored in an agent's tool list through
  // the agent save (create, update, bulk edit and its preview), so a tool outside the user's
  // grants is attached; a refusal that does not say where the tool comes from.
  test('the agent save refuses every server tool name', async () => {
    const scene = await world();
    for (const tool of serverTools) {
      const refusals = [
        await harness.api(scene.user, 'POST', '/api/v1/agents', body('New', ['Read', tool])),
        await harness.api(
          scene.user,
          'PUT',
          `/api/v1/agents/${scene.agent}`,
          body('Operator', ['Read', tool]),
        ),
        await harness.api(scene.user, 'PUT', '/api/v1/agents/bulk', {
          agentIds: [scene.agent],
          changes: { tools: { add: [tool] } },
        }),
        await harness.api(scene.user, 'POST', '/api/v1/agents/bulk/preview', {
          agentIds: [scene.agent],
          changes: { tools: { add: [tool] } },
        }),
      ];
      expect(refusals.map(({ status }) => status)).toEqual([400, 400, 400, 400]);
      for (const refusal of refusals) expect(JSON.stringify(refusal.json)).toContain(REFUSED(tool));
    }
    expect(
      (await harness.api(scene.user, 'GET', `/api/v1/agents/${scene.agent}`)).json.tools,
    ).toEqual(['Read']);
  });

  // High tier. Bug caught: a write_agent create or update naming a server tool stored as a pending
  // request, so the Inbox offers the user a one-click grant the Tools tab is the only door for.
  test('write_agent create and update naming a server tool are refused at propose, nothing stored', async () => {
    const scene = await world();
    const boss = await proposer(scene);
    for (const tool of serverTools) {
      expect(
        await whyRefused(async () =>
          propose(scene, boss, null, { ...body('Newcomer', ['Read', tool]), description: null }),
        ),
      ).toContain(REFUSED(tool));
      expect(
        await whyRefused(async () => propose(scene, boss, scene.agent, { tools: ['Read', tool] })),
      ).toContain(REFUSED(tool));
    }
    expect(await pendingCount(scene.user)).toBe(0);
    // an ordinary change to the same agent still files a request
    expect(
      (await propose(scene, boss, scene.agent, { tools: ['Read', 'Write'] })).entry.status,
    ).toBe('pending');
  });

  // High tier. Bug caught: a request pending from before the rule (inserted directly) approved and
  // so applying a server tool name; a refused approval that drops the request or changes the agent.
  test('a pending request naming a server tool is refused at approval and stays pending', async () => {
    const scene = await world();
    const boss = await proposer(scene);
    const { default: LibraryChange } = await import('../database/models/LibraryChange');
    const { default: Session } = await import('../database/models/Session');
    const { specs } = await import('../modules/library/changeKinds');
    const { approveChange } = await import('../modules/library/changes');
    const base = await specs.agent.current(scene.user, scene.agent, undefined, false);
    if (base === null) throw new Error('the seeded agent is missing');
    const sessionId = crypto.randomUUID();
    await Session.create({
      id: sessionId,
      accountId: await harness.newAccount(scene.user),
      userId: scene.user,
      agentId: boss,
    });
    const request = async (proposed: object, targetId: number | null, from: typeof base | null) =>
      LibraryChange.create({
        userId: scene.user,
        proposerSessionId: sessionId,
        proposerAgentId: boss,
        kind: 'agent',
        operation: targetId === null ? 'create' : 'update',
        targetId,
        base: from,
        proposed: proposed as never,
        changedFields: ['tools'],
        reason: 'from before',
      });
    const update = await request({ ...base, tools: ['Read', RUN] }, scene.agent, base);
    const create = await request({ ...base, name: 'Born with it', tools: [OBSERVE] }, null, null);

    for (const [pending, tool] of [
      [update, RUN],
      [create, OBSERVE],
    ] as const) {
      expect(await whyRefused(async () => approveChange(scene.user, pending.id))).toContain(
        REFUSED(tool),
      );
      expect((await LibraryChange.findByPk(pending.id))?.status).toBe('pending');
    }
    const { default: Agent } = await import('../database/models/Agent');
    expect((await Agent.findByPk(scene.agent))?.tools).toEqual(['Read']);
    expect(await Agent.count({ where: { userId: scene.user, name: 'Born with it' } })).toBe(0);
  });
});
