import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * One cross-user negative per library resource type, the minimum the Backend SOP asks for: the
 * ownership scoping every endpoint repeats (`where: { id, userId }`) is what these catch the loss
 * of. Run with the compose stack up: see harness.ts.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
}, 120_000);

afterAll(async () => {
  await h.stop();
}, 60_000);

const LIVENESS = 30_000;

const resources: Array<[type: string, path: string, body: Record<string, unknown>]> = [
  [
    'rule',
    '/api/v1/rules',
    { name: 'R', description: 'd', content: 'c', trigger: { by: 'ALWAYS' } },
  ],
  ['runbook', '/api/v1/runbooks', { name: 'B', description: 'd', content: 'c' }],
  [
    'agent',
    '/api/v1/agents',
    {
      name: 'A',
      definition: '',
      defaultModel: 'sonnet',
      defaultEffort: 'low',
      tools: [],
      ruleIds: [],
      runbookIds: [],
      projectIds: [],
    },
  ],
];

describe('another user’s library items', () => {
  // High tier (authorization). Bug caught: an endpoint that forgets to scope by user lets user B
  // read, overwrite or delete user A's row (an IDOR), invisible until someone exploits it.
  test.each(resources)(
    '%s: user B cannot read, change or delete user A’s',
    async (_type, path, body) => {
      const userA = await h.newUser();
      const userB = await h.newUser();
      const created = await h.api(userA, 'POST', path, body);
      expect(created.status).toBe(201);
      const item = `${path}/${created.json.id}`;

      expect((await h.api(userB, 'GET', item)).status).toBe(404);
      expect((await h.api(userB, 'PUT', item, { ...body, name: 'Taken' })).status).toBe(404);
      expect((await h.api(userB, 'DELETE', item)).status).toBe(404);
      expect((await h.api(userB, 'GET', path)).json).toEqual([]);

      const mine = await h.api(userA, 'GET', item);
      expect(mine.status).toBe(200);
      expect(mine.json.name).toBe(body['name']);
    },
    LIVENESS,
  );
});
