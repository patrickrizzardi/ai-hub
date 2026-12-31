import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { agentBody } from './seeds';

/*
 * One cross-user negative per library resource type, the minimum the Backend SOP asks for: the
 * ownership scoping every endpoint repeats (`where: { id, userId }`) is what these catch the loss
 * of. Run with the compose stack up: see harness.ts.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

// reads: the item's read-only sub-resources (paths after the item's own), also refused to user B
const resources: Array<
  [type: string, path: string, body: Record<string, unknown>, reads: Array<string>]
> = [
  [
    'rule',
    '/api/v1/rules',
    { name: 'R', description: 'd', content: 'c', trigger: { by: 'ALWAYS' }, roleIds: [] },
    [],
  ],
  ['runbook', '/api/v1/runbooks', { name: 'B', description: 'd', content: 'c', roleIds: [] }, []],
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
      roleIds: [],
      excludedRuleIds: [],
      excludedRunbookIds: [],
    },
    ['/prompt'],
  ],
];

describe('another user’s library items', () => {
  // High tier (authorization). Bug caught: an endpoint that forgets to scope by user lets user B
  // read, overwrite or delete user A's row (an IDOR), invisible until someone exploits it.
  test.each(resources)(
    '%s: user B cannot read, change or delete user A’s',
    async (_type, path, body, reads) => {
      const userA = await h.newUser();
      const userB = await h.newUser();
      const created = await h.api(userA, 'POST', path, body);
      expect(created.status).toBe(201);
      const item = `${path}/${created.json.id}`;

      expect((await h.api(userB, 'GET', item)).status).toBe(404);
      for (const read of reads) {
        expect((await h.api(userB, 'GET', `${item}${read}`)).status).toBe(404);
        expect((await h.api(userA, 'GET', `${item}${read}`)).status).toBe(200);
      }
      expect((await h.api(userB, 'PUT', item, { ...body, name: 'Taken' })).status).toBe(404);
      expect((await h.api(userB, 'DELETE', item)).status).toBe(404);
      expect((await h.api(userB, 'GET', path)).json).toEqual([]);

      const mine = await h.api(userA, 'GET', item);
      expect(mine.status).toBe(200);
      expect(mine.json.name).toBe(body['name']);
    },
  );
});

describe('an agent that links another user’s rule or runbook', () => {
  // High tier (authorization). Bug caught: an agent save that links user A's rule or runbook
  // answers 500 (the database's composite foreign key firing) instead of the 404 the ownership
  // check gives, or, if that check and the key both went, links across users silently.
  test.each([
    ['rule', '/api/v1/rules', 'ruleIds'],
    ['runbook', '/api/v1/runbooks', 'runbookIds'],
  ] as const)(
    'a save or update linking user A’s %s answers 404 and links nothing',
    async (_type, path, linkField) => {
      const userA = await h.newUser();
      const userB = await h.newUser();
      const item = resources.find(([, itemPath]) => itemPath === path)?.[2] ?? {};
      const theirs = await h.api(userA, 'POST', path, item);
      expect(theirs.status).toBe(201);

      const refused = await h.api(
        userB,
        'POST',
        '/api/v1/agents',
        agentBody({
          name: 'A',
          definition: '',
          defaultModel: 'sonnet',
          tools: [],
          [linkField]: [theirs.json.id],
        }),
      );
      expect(refused.status).toBe(404);
      expect((await h.api(userB, 'GET', '/api/v1/agents')).json).toEqual([]);

      const mine = await h.api(
        userB,
        'POST',
        '/api/v1/agents',
        agentBody({
          name: 'A',
          definition: '',
          defaultModel: 'sonnet',
          tools: [],
          [linkField]: [],
        }),
      );
      expect(mine.status).toBe(201);
      const updated = await h.api(
        userB,
        'PUT',
        `/api/v1/agents/${mine.json.id}`,
        agentBody({
          name: 'A',
          definition: '',
          defaultModel: 'sonnet',
          tools: [],
          [linkField]: [theirs.json.id],
        }),
      );
      expect(updated.status).toBe(404);
      expect((await h.api(userB, 'GET', `/api/v1/agents/${mine.json.id}`)).json[linkField]).toEqual(
        [],
      );
    },
  );
});

describe('a duplicate name', () => {
  // Medium tier (an endpoint's error state a caller handles differently). Bug caught: a second
  // rule or runbook with a name the user already uses answering 500 instead of 409, on create and
  // on a rename; and the unique index applying across users instead of per user.
  test.each([
    ['rule', '/api/v1/rules'],
    ['runbook', '/api/v1/runbooks'],
  ] as const)(
    'a %s named like one the user has answers 409, for another user it is fine',
    async (_type, path) => {
      const userA = await h.newUser();
      const userB = await h.newUser();
      const body = (name: string) => ({
        ...(resources.find(([, itemPath]) => itemPath === path)?.[2] ?? {}),
        name,
      });
      expect((await h.api(userA, 'POST', path, body('Same'))).status).toBe(201);
      const duplicate = await h.api(userA, 'POST', path, body('Same'));
      expect(duplicate.status).toBe(409);
      expect(duplicate.json.error).toContain('already have');

      const other = await h.api(userA, 'POST', path, body('Other'));
      expect(other.status).toBe(201);
      expect((await h.api(userA, 'PUT', `${path}/${other.json.id}`, body('Same'))).status).toBe(
        409,
      );
      expect((await h.api(userB, 'POST', path, body('Same'))).status).toBe(201);
    },
  );
});
