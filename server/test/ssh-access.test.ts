import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { AgentInputSchema, AgentUpdateSchema } from '../../shared/validation/Agent';
import { SshAccessStateSchema, SshAccessViewSchema } from '../../shared/validation/SshAccess';
import type { SshAccessKind, SshAccessLevel } from '../../shared/validation/SshAccess';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Per-agent SSH access (hostAccess/sshAccess.ts, transport/http/sshAccess.ts) through the real HTTP
 * layer and a real database. High tier (authorization: which agent may run commands on a user's
 * servers): the effective-access rule is a table of cases, the routes and the cross-user rule each
 * have their edges, and the refusal of the name in a tool list is the only door the user's access
 * has besides. Eight tests: a case table that runs as one test per row, then one each for the
 * routes' shapes and errors, the cross-user rule, the grant of the tool, the save's refusal and
 * the push.
 */

let h: Harness;
let owner = 0;
let stranger = 0;
const api = '/api/v1';

beforeAll(async () => {
  h = await startHarness();
  owner = await h.newUser();
  stranger = await h.newUser();
});

afterAll(async () => {
  await h.stop();
});

const accessPath = (agent: number): string => `${api}/agents/${agent}/ssh-access`;

const state = async (
  user: number,
  agent: number,
): Promise<{ base: number | null; layer: number | null }> => {
  const response = await h.api(user, 'GET', accessPath(agent));
  expect(response.status).toBe(200);
  const parsed = v.parse(SshAccessStateSchema, response.json);
  return { base: parsed.base?.id ?? null, layer: parsed.layer?.id ?? null };
};

// Nothing writes a layer through a route yet (the access request tool does, later): the module's own
// door is what that tool will call.
const grantLayer = async (
  agent: number,
  hours: number | null = 1,
  level: SshAccessLevel = 'admin',
): Promise<number> => {
  const { replaceAccess } = await import('../modules/hostAccess/sshAccess');
  const granted = await replaceAccess(owner, agent, 'layer', { hours, level });
  if (!granted.ok) throw granted.error;
  return granted.value.id;
};

const grantBase = async (
  agent: number,
  hours: number | null = 1,
  level: SshAccessLevel = 'admin',
): Promise<number> => {
  const response = await h.api(owner, 'PUT', accessPath(agent), { hours, level });
  expect(response.status).toBe(200);
  return v.parse(SshAccessViewSchema, response.json).id;
};

// Time passes for a row: it began long ago and its time ran out an hour ago. The database's clock
// is the one that judges, so a test moves the row, not the clock.
const expire = async (id: number): Promise<void> => {
  const { default: SshAccess } = await import('../database/models/SshAccess');
  await SshAccess.sequelize?.query(
    `UPDATE "sshAccess" SET "createdAt" = now() - interval '3 hours',
       "expiresAt" = now() - interval '1 hour' WHERE "id" = ${id}`,
  );
};

const effective = async (agent: number): Promise<SshAccessKind | null> => {
  const { effectiveAccess } = await import('../modules/hostAccess/sshAccess');
  return (await effectiveAccess(owner, agent))?.kind ?? null;
};

const newAgent = async (user = owner): Promise<number> =>
  h.newAgent(user, { name: `agent ${crypto.randomUUID()}` });

describe('effective access', () => {
  // High tier. Bug caught, one row each: a layer that does not sit over the base; an ended layer
  // that leaves the agent with nothing although its base is live (or with access although the base
  // ended meanwhile); a revoked base that comes back when a layer ends; a revoke of the layer that
  // does not return the agent to the base; a new layer that drops the base; a time that ran out
  // still counted as access, and a grant with no time limit that is not.
  const cases: Array<[string, (agent: number) => Promise<void>, SshAccessKind | null]> = [
    ['no grant is no access', async () => undefined, null],
    ['a base alone', async (agent) => void (await grantBase(agent)), 'base'],
    ['a base with no time limit', async (agent) => void (await grantBase(agent, null)), 'base'],
    [
      'a layer sits over the base',
      async (agent) => {
        await grantBase(agent);
        await grantLayer(agent);
      },
      'layer',
    ],
    [
      'the agent returns to the base when the layer ends by its time',
      async (agent) => {
        await grantBase(agent);
        await expire(await grantLayer(agent));
      },
      'base',
    ],
    [
      'the agent returns to the base when the layer is revoked',
      async (agent) => {
        await grantBase(agent);
        await grantLayer(agent);
        expect((await h.api(owner, 'DELETE', `${accessPath(agent)}/layer`)).status).toBe(200);
      },
      'base',
    ],
    [
      'no return when the base ended while the layer ran',
      async (agent) => {
        await expire(await grantBase(agent));
        await expire(await grantLayer(agent));
      },
      null,
    ],
    [
      'revoking the base during a layer ends the base for good: the layer runs on',
      async (agent) => {
        await grantBase(agent);
        await grantLayer(agent);
        expect((await h.api(owner, 'DELETE', accessPath(agent))).status).toBe(200);
      },
      'layer',
    ],
    [
      'and when that layer ends there is no access',
      async (agent) => {
        await grantBase(agent);
        const layer = await grantLayer(agent);
        await h.api(owner, 'DELETE', accessPath(agent));
        await expire(layer);
      },
      null,
    ],
    [
      'a new layer replaces the old one and keeps the base',
      async (agent) => {
        await grantBase(agent);
        const first = await grantLayer(agent);
        await grantLayer(agent);
        await expire(await grantLayer(agent));
        expect(first).toBeGreaterThan(0);
      },
      'base',
    ],
    [
      'a base whose time ran out is no access',
      async (agent) => void (await expire(await grantBase(agent))),
      null,
    ],
  ];

  test.each(cases)('%s', async (_name, arrange, expected) => {
    const agent = await newAgent();
    await arrange(agent);
    expect(await effective(agent)).toBe(expected);
  });
});

describe('the access routes', () => {
  // High tier (untrusted input, and the shapes the client builds against). Bug caught: a grant that
  // answers something other than the full row, a replace that leaves two live bases, an `hours`
  // outside 1 to 720 or not a whole number (or left out) that is stored, a revoke with nothing to
  // revoke that answers 200, and a GET that shows an ended row.
  test('grant, replace and revoke answer the full row, and a bad hours is a 400 naming it', async () => {
    const agent = await newAgent();
    expect(await state(owner, agent)).toEqual({ base: null, layer: null });
    expect((await h.api(owner, 'DELETE', accessPath(agent))).status).toBe(404);
    expect((await h.api(owner, 'DELETE', `${accessPath(agent)}/layer`)).status).toBe(404);

    const before = Date.now();
    const granted = await h.api(owner, 'PUT', accessPath(agent), { hours: 2, level: 'admin' });
    expect(granted.status).toBe(200);
    const row = v.parse(SshAccessViewSchema, granted.json);
    expect(row).toMatchObject({ agentId: agent, kind: 'base', level: 'admin', revokedAt: null });
    // two hours from now, by the database's clock, within the minute the test took
    expect(Date.parse(row.expiresAt ?? '') - before).toBeGreaterThan(2 * 3_600_000 - 60_000);
    expect(Date.parse(row.expiresAt ?? '') - before).toBeLessThan(2 * 3_600_000 + 60_000);

    const noLimit = v.parse(
      SshAccessViewSchema,
      (await h.api(owner, 'PUT', accessPath(agent), { hours: null })).json,
    );
    expect(noLimit).toMatchObject({ kind: 'base', expiresAt: null });
    expect(noLimit.id).not.toBe(row.id);
    expect(await state(owner, agent)).toEqual({ base: noLimit.id, layer: null });

    for (const body of [{ hours: 0 }, { hours: 721 }, { hours: 1.5 }, { hours: '3' }]) {
      const refused = await h.api(owner, 'PUT', accessPath(agent), body);
      expect(refused.status).toBe(400);
      expect(refused.json.issues.map((issue: { path: string }) => issue.path)).toEqual(['hours']);
    }
    // neither until nor hours is a 400 naming until
    const neither = await h.api(owner, 'PUT', accessPath(agent), {});
    expect(neither.status).toBe(400);
    expect(neither.json.issues.map((issue: { path: string }) => issue.path)).toEqual(['until']);
    expect((await h.api(owner, 'PUT', accessPath(agent), { hours: 720 })).status).toBe(200);
    expect((await h.api(owner, 'PUT', accessPath(agent), { hours: 1 })).status).toBe(200);

    const revoked = v.parse(
      SshAccessViewSchema,
      (await h.api(owner, 'DELETE', accessPath(agent))).json,
    );
    expect(revoked.revokedAt).not.toBeNull();
    expect(await state(owner, agent)).toEqual({ base: null, layer: null });
    expect((await h.api(owner, 'DELETE', accessPath(agent))).status).toBe(404);
  });

  // High tier (the cross-user negative for the resource). Bug caught: another user's agent read,
  // granted or revoked through a guessed id, or an answer that tells a missing agent from one that
  // is someone else's.
  test("another user's agent answers 404 on every route, as one that does not exist", async () => {
    const theirs = await newAgent(stranger);
    await h.api(stranger, 'PUT', accessPath(theirs), { hours: 1, level: 'admin' });
    for (const [method, path, body] of [
      ['GET', accessPath(theirs), undefined],
      ['PUT', accessPath(theirs), { hours: 1, level: 'admin' }],
      ['DELETE', accessPath(theirs), undefined],
      ['DELETE', `${accessPath(theirs)}/layer`, undefined],
    ] as const) {
      const mine = await h.api(owner, method, path, body);
      const nobody = await h.api(owner, method, accessPath(999_999_999), body);
      expect([method, mine.status, mine.json]).toEqual([method, 404, nobody.json]);
    }
    // and their access is as it was
    expect((await state(stranger, theirs)).base).not.toBeNull();
  });
});

describe('the level of an access row', () => {
  // High tier (authorization: the level decides whether an agent may run free commands). Bug caught:
  // a first grant with no level that is stored as some default; a level outside observe and admin
  // accepted; a PUT that leaves the level out resetting a live base's level (it must keep it); a flip
  // that answers less than the full row or leaves two live bases; a GET or a layer row without its
  // level.
  test('PUT names the level on create, keeps it when left out and flips it in one call', async () => {
    const agent = await newAgent();
    for (const body of [{ hours: 1 }, { hours: 1, level: 'root' }, { hours: 1, level: null }]) {
      const refused = await h.api(owner, 'PUT', accessPath(agent), body);
      expect(refused.status).toBe(400);
      expect(refused.json.issues.map((issue: { path: string }) => issue.path)).toEqual(['level']);
    }
    expect(await state(owner, agent)).toEqual({ base: null, layer: null });

    const observe = v.parse(
      SshAccessViewSchema,
      (await h.api(owner, 'PUT', accessPath(agent), { hours: 2, level: 'observe' })).json,
    );
    expect(observe).toMatchObject({ kind: 'base', level: 'observe', revokedAt: null });

    const kept = v.parse(
      SshAccessViewSchema,
      (await h.api(owner, 'PUT', accessPath(agent), { hours: 5 })).json,
    );
    expect(kept).toMatchObject({ kind: 'base', level: 'observe' });
    expect(kept.id).not.toBe(observe.id);

    const flipped = await h.api(owner, 'PUT', accessPath(agent), { hours: null, level: 'admin' });
    expect(flipped.status).toBe(200);
    const admin = v.parse(SshAccessViewSchema, flipped.json);
    expect(admin).toMatchObject({
      agentId: agent,
      kind: 'base',
      level: 'admin',
      expiresAt: null,
      revokedAt: null,
    });
    const stateNow = v.parse(
      SshAccessStateSchema,
      (await h.api(owner, 'GET', accessPath(agent))).json,
    );
    expect(stateNow).toEqual({ base: admin, layer: null });

    await grantLayer(agent, 1, 'observe');
    expect(
      v.parse(SshAccessStateSchema, (await h.api(owner, 'GET', accessPath(agent))).json),
    ).toMatchObject({ base: { level: 'admin' }, layer: { level: 'observe' } });
  });

  // High tier. Bug caught: an expired base whose level a later level-less PUT inherits (a level is
  // kept only from a live base).
  test('a level left out is refused when the base ran out', async () => {
    const agent = await newAgent();
    await expire(await grantBase(agent, 1, 'admin'));
    const refused = await h.api(owner, 'PUT', accessPath(agent), { hours: 1 });
    expect(refused.status).toBe(400);
    expect(refused.json.issues.map((issue: { path: string }) => issue.path)).toEqual(['level']);
  });
});

describe('the tools a level gives', () => {
  const tools = async (agent: number): Promise<Array<string>> => {
    const { grantedHubTools } = await import('../modules/org/reach');
    return (await grantedHubTools(owner, agent, null))
      .filter((name) => name.startsWith('mcp__hub__ssh'))
      .toSorted();
  };

  // High tier (authorization). Bug caught: ssh served at observe, or ssh_probe missing at admin.
  test('observe gets ssh_probe only and admin both', async () => {
    const agent = await newAgent();
    expect(await tools(agent)).toEqual([]);
    await grantBase(agent, 1, 'observe');
    expect(await tools(agent)).toEqual(['mcp__hub__ssh_probe']);
    await grantBase(agent, 1, 'admin');
    expect(await tools(agent)).toEqual([
      'mcp__hub__ssh',
      'mcp__hub__ssh_fetch',
      'mcp__hub__ssh_probe',
    ]);
  });

  // High tier. Bug caught: the level of the base used while a layer of another level runs (the
  // effective row decides), or not returning to the base's level when the layer ends.
  test('the effective row decides the level', async () => {
    const agent = await newAgent();
    await grantBase(agent, 1, 'admin');
    await grantLayer(agent, 1, 'observe');
    expect(await tools(agent)).toEqual(['mcp__hub__ssh_probe']);
    await h.api(owner, 'DELETE', `${accessPath(agent)}/layer`);
    expect(await tools(agent)).toEqual([
      'mcp__hub__ssh',
      'mcp__hub__ssh_fetch',
      'mcp__hub__ssh_probe',
    ]);
  });
});

describe('the ssh tool as the agent has it', () => {
  // High tier (authorization). Bug caught: the tool served to an agent with no access, or still served
  // after a revoke or after its time ran out; an agent that keeps it when the user's other agent
  // gets access; the tool list granting it.
  test('is granted while access is live and by nothing else', async () => {
    const { grantedHubTools } = await import('../modules/org/reach');
    const granted = async (agent: number): Promise<boolean> =>
      (await grantedHubTools(owner, agent, null)).includes('mcp__hub__ssh');
    const [one, other, expired] = [await newAgent(), await newAgent(), await newAgent()];
    expect(await granted(one)).toBe(false);
    await grantBase(one);
    expect(await granted(one)).toBe(true);
    expect(await granted(other)).toBe(false);
    // the agent's own read says so too: the Tools tab shows what the agent is served
    const read = await h.api(owner, 'GET', `${api}/agents/${one}`);
    expect(read.json.grantedHubTools).toContain('mcp__hub__ssh');
    await h.api(owner, 'DELETE', accessPath(one));
    expect(await granted(one)).toBe(false);
    await expire(await grantBase(expired));
    expect(await granted(expired)).toBe(false);
    // only a layer, then the layer's end
    await grantLayer(other);
    expect(await granted(other)).toBe(true);
  });

  // High tier. Bug caught: an agent giving itself the tool (write_agent shares the schemas the
  // save uses), by its full name or the bare name it is called by.
  test('cannot be named in an agent tool list, by a save or by write_agent', async () => {
    const agent = await newAgent();
    const body = (await h.api(owner, 'GET', `${api}/agents/${agent}`)).json;
    const base = {
      name: body.name,
      definition: body.definition,
      defaultModel: body.defaultModel,
      defaultEffort: body.defaultEffort,
      roleIds: [],
      ruleIds: [],
      runbookIds: [],
      projectIds: [],
      excludedRuleIds: [],
      excludedRunbookIds: [],
    };
    for (const name of [
      'mcp__hub__ssh',
      'ssh',
      'mcp__hub__ssh_probe',
      'ssh_probe',
      'mcp__hub__ssh_fetch',
      'ssh_fetch',
    ]) {
      const saved = await h.api(owner, 'PUT', `${api}/agents/${agent}`, {
        ...base,
        tools: ['Read', name],
      });
      expect(saved.status).toBe(400);
      expect(saved.json.issues[0].message).toContain('cannot be in a tool list');
      // write_agent's proposals are parsed by these two schemas (library/changeKinds.ts)
      expect(v.safeParse(AgentInputSchema, { ...base, tools: [name] }).success).toBe(false);
      expect(v.safeParse(AgentUpdateSchema, { ...base, tools: [name] }).success).toBe(false);
    }
    expect((await h.api(owner, 'GET', `${api}/agents/${agent}`)).json.tools).not.toContain(
      'mcp__hub__ssh',
    );
  });
});

describe('the push', () => {
  // Medium tier (a push the client keys on). Bug caught: a replace that pushes only the new row, so
  // another tab keeps the ended one, or a revoke that pushes nothing.
  test('a replace pushes the ended row then the new one, and a revoke pushes the ended row', async () => {
    const agent = await newAgent();
    const first = await grantBase(agent);
    const socket = h.connect(owner);
    await socket.opened;
    const second = await grantBase(agent);
    const ended = await socket.next(
      (m) => m.type === 'rowUpdated' && m.kind === 'sshAccess' && m.row.id === first,
    );
    expect(ended.row).toMatchObject({ agentId: agent, kind: 'base' });
    expect(ended.row.revokedAt).not.toBeNull();
    const created = await socket.next(
      (m) => m.type === 'rowUpdated' && m.kind === 'sshAccess' && m.row.id === second,
    );
    expect(created.row.revokedAt).toBeNull();
    await h.api(owner, 'DELETE', accessPath(agent));
    const revoked = await socket.next(
      (m) =>
        m.type === 'rowUpdated' &&
        m.kind === 'sshAccess' &&
        m.row.id === second &&
        m.row.revokedAt !== null,
    );
    expect(revoked.row.kind).toBe('base');
  });
});
