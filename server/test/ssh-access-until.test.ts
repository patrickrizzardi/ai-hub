import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { SshAccessViewSchema } from '../../shared/validation/SshAccess';
import type { SshAccessKind } from '../../shared/validation/SshAccess';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * SSH access that lasts until one board card or plan is done or cancelled (migration 109,
 * hostAccess/sshAccess.ts, sshUntilTarget.ts), through the real HTTP layer, the real board moves and
 * a real database. High tier (authorization: when an agent's access to the user's servers ends, and
 * whose cards may decide it): each test names the bug it catches.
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

const newAgent = async (user = owner): Promise<number> =>
  h.newAgent(user, { name: `agent ${crypto.randomUUID()}` });

// the version each card was last seen at (the board's moves are versioned; there is no read of one card)
const cardVersions = new Map<number, number>();

const newCard = async (user = owner): Promise<{ id: number }> => {
  const made = await h.api(user, 'POST', `${api}/tasks`, { title: 'Ship the thing' });
  expect(made.status).toBe(200);
  cardVersions.set(made.json.id as number, made.json.version as number);
  return { id: made.json.id as number };
};

const newPlan = async (user = owner): Promise<{ id: number; version: number }> => {
  const made = await h.api(user, 'POST', `${api}/plans`, {
    title: 'Ship the plan',
    projectId: await h.newProject(user, `project ${crypto.randomUUID()}`),
  });
  expect(made.status).toBe(200);
  return { id: made.json.id as number, version: made.json.version as number };
};

// Moves a card through the board's own route.
const moveCard = async (id: number, to: string, user = owner): Promise<void> => {
  const moved = await h.api(user, 'POST', `${api}/tasks/${id}/move`, {
    version: cardVersions.get(id),
    to,
  });
  if (moved.status !== 200) throw new Error(JSON.stringify(moved.json));
  cardVersions.set(id, moved.json.version as number);
};

const movePlan = async (id: number, status: string, user = owner): Promise<void> => {
  const current = await h.api(user, 'GET', `${api}/plans/${id}`);
  const edited = await h.api(user, 'PATCH', `${api}/plans/${id}`, {
    version: current.json.version,
    status,
  });
  expect(edited.status).toBe(200);
};

const grantBase = async (agent: number, body: object): Promise<number> => {
  const response = await h.api(owner, 'PUT', accessPath(agent), { level: 'admin', ...body });
  expect(response.status).toBe(200);
  return v.parse(SshAccessViewSchema, response.json).id;
};

// A layer has no route (an approved request writes it): the module's own door is what approval calls.
const grantLayer = async (agent: number, until: object): Promise<number> => {
  const { replaceAccess } = await import('../modules/hostAccess/sshAccess');
  const granted = await replaceAccess(owner, agent, 'layer', { until, level: 'admin' });
  if (!granted.ok) throw granted.error;
  return granted.value.id;
};

const effective = async (agent: number): Promise<SshAccessKind | null> => {
  const { effectiveAccess } = await import('../modules/hostAccess/sshAccess');
  return (await effectiveAccess(owner, agent))?.kind ?? null;
};

const revokedAtOf = async (id: number): Promise<unknown> => {
  const { default: SshAccess } = await import('../database/models/SshAccess');
  return (await SshAccess.findByPk(id))?.revokedAt ?? null;
};

describe('access until a card is done', () => {
  // Bug caught: a grant until a card that does not say so (until none, expiresAt set); a card moved
  // to done or cancelled that leaves the access live; a reopened card that brings the access back
  // (the access must be gone for good, a new grant is needed); a card of the same user that is not
  // the named one ending it.
  for (const finish of ['done', 'cancelled']) {
    test(`a base until a card ends when the card is ${finish}, and reopening does not restore it`, async () => {
      const agent = await newAgent();
      const card = await newCard();
      const other = await newCard();
      const id = await grantBase(agent, { until: { kind: 'task', taskId: card.id } });
      const view = (await h.api(owner, 'GET', accessPath(agent))).json.base;
      expect(view).toMatchObject({
        id,
        kind: 'base',
        until: { kind: 'task', taskId: card.id },
        expiresAt: null,
        revokedAt: null,
      });
      expect(await effective(agent)).toBe('base');

      await moveCard(card.id, 'inProgress');
      await moveCard(other.id, 'cancelled');
      expect(await effective(agent)).toBe('base');

      await moveCard(card.id, finish);
      expect(await effective(agent)).toBeNull();
      expect((await h.api(owner, 'GET', accessPath(agent))).json).toEqual({
        base: null,
        layer: null,
      });
      expect(await revokedAtOf(id)).not.toBeNull();

      await moveCard(card.id, 'inProgress');
      expect(await effective(agent)).toBeNull();
      expect((await h.api(owner, 'GET', accessPath(agent))).json.base).toBeNull();
    });
  }
});

describe('access until a plan is done', () => {
  // Bug caught: a plan that finishes without ending the access (the trigger on the plan's status);
  // a reopened plan that restores it; a layer that outlives the plan its base-mate ended with; a
  // plan edit that does not change the status ending it.
  for (const finish of ['done', 'cancelled']) {
    test(`a layer until a plan ends when the plan is ${finish}, and reopening does not restore it`, async () => {
      const agent = await newAgent();
      const plan = await newPlan();
      const base = await grantBase(agent, { until: { kind: 'none' } });
      const layer = await grantLayer(agent, { kind: 'plan', planId: plan.id });
      expect(await effective(agent)).toBe('layer');

      await movePlan(plan.id, 'inProgress');
      expect(await effective(agent)).toBe('layer');

      await movePlan(plan.id, finish);
      // the layer is gone, the base under it stays: the agent is back on it
      expect(await effective(agent)).toBe('base');
      expect(await revokedAtOf(layer)).not.toBeNull();
      expect(await revokedAtOf(base)).toBeNull();

      await movePlan(plan.id, 'inProgress');
      expect(await effective(agent)).toBe('base');
      expect((await h.api(owner, 'GET', accessPath(agent))).json.layer).toBeNull();
    });
  }
});

describe('whose card, and which', () => {
  // Bug caught: another user's card or plan accepted (a stranger's board deciding when this user's
  // agent loses access, or its existence leaking by a different answer than a missing one); a card
  // that is already finished accepted (an access that ends before it starts, and could be read as
  // live); a grant that is refused leaving the agent's earlier access ended.
  test("another user's card or plan answers 404, as one that does not exist, and the earlier access stays", async () => {
    const agent = await newAgent();
    const earlier = await grantBase(agent, { until: { kind: 'none' } });
    const strangersCard = await newCard(stranger);
    const strangersPlan = await newPlan(stranger);
    const missing = await h.api(owner, 'PUT', accessPath(agent), {
      level: 'admin',
      until: { kind: 'task', taskId: 999_999_999 },
    });
    expect(missing.status).toBe(404);
    for (const until of [
      { kind: 'task', taskId: strangersCard.id },
      { kind: 'plan', planId: strangersPlan.id },
    ]) {
      const refused = await h.api(owner, 'PUT', accessPath(agent), { level: 'admin', until });
      expect(refused.status).toBe(404);
      if (until.kind === 'task') expect(refused.json).toEqual(missing.json);
    }
    expect((await h.api(owner, 'GET', accessPath(agent))).json.base.id).toBe(earlier);
    expect(await effective(agent)).toBe('base');
  });

  test('a card or plan that is already done or cancelled answers 409, and a bad until answers 400', async () => {
    const agent = await newAgent();
    const card = await newCard();
    await moveCard(card.id, 'cancelled');
    const plan = await newPlan();
    await movePlan(plan.id, 'cancelled');
    for (const until of [
      { kind: 'task', taskId: card.id },
      { kind: 'plan', planId: plan.id },
    ]) {
      const refused = await h.api(owner, 'PUT', accessPath(agent), { level: 'admin', until });
      expect(refused.status).toBe(409);
    }
    for (const [body, path] of [
      [{ until: { kind: 'task' } }, 'until.taskId'],
      [{ until: { kind: 'task', taskId: 0 } }, 'until.taskId'],
      [{ until: { kind: 'forever' } }, 'until.kind'],
      [{ until: { kind: 'none' }, hours: 3 }, 'until'],
    ] as const) {
      const refused = await h.api(owner, 'PUT', accessPath(agent), { level: 'admin', ...body });
      expect(refused.status).toBe(400);
      expect(refused.json.issues.map((issue: { path: string }) => issue.path)).toEqual([path]);
    }
    expect(await effective(agent)).toBeNull();
  });

  // Bug caught: the older { hours } body or the new hours and none kinds changing meaning: the
  // answer's `until` and expiresAt must agree.
  test('hours, none and the older hours body say the same thing in until', async () => {
    const agent = await newAgent();
    await grantBase(agent, { until: { kind: 'hours', hours: 3 } });
    const hours = (await h.api(owner, 'GET', accessPath(agent))).json.base;
    expect(hours.until).toEqual({ kind: 'hours', hours: 3 });
    expect(Date.parse(hours.expiresAt) - Date.parse(hours.createdAt)).toBe(3 * 3_600_000);
    await grantBase(agent, { hours: 5 });
    expect((await h.api(owner, 'GET', accessPath(agent))).json.base.until).toEqual({
      kind: 'hours',
      hours: 5,
    });
    await grantBase(agent, { hours: null });
    const none = (await h.api(owner, 'GET', accessPath(agent))).json.base;
    expect([none.until, none.expiresAt]).toEqual([{ kind: 'none' }, null]);
  });
});
