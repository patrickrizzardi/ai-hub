import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ChangeReach } from '../../shared/validation/ChangeReach';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * GET /library-changes/:id/reach (modules/library/changeReach.ts): who a pending rule or runbook
 * change reaches now and after approval, through the real app and database. Medium tier (one
 * endpoint over the Library's resolver, which has its own tests): it catches a reach worked out
 * differently from the "Used by" list, a proposed role or project ignored, a create given agents it
 * cannot have yet, and a stranger or a non-rule change reading it.
 */

let h: Harness;
let user: number;
const agents = { viaA: 0, viaB: 0, byHand: 0, excluded: 0, inProject: 0 };
let ruleId: number;
let roleA: number;
let roleB: number;
let project: number;

const ALWAYS = { by: 'ALWAYS' };

beforeAll(async () => {
  h = await startHarness();
  user = await h.newUser();
  roleA = await h.newRole(user, 'engineer');
  roleB = await h.newRole(user, 'reviewer');
  project = await h.newProject(user, 'alpha');
  ruleId = await h.newRule(user, {
    name: 'Commit standard',
    description: 'How to commit',
    content: 'Commit small.',
    trigger: ALWAYS,
    roleIds: [roleA],
  });
  // gets the rule through engineer
  agents.viaA = await h.newAgent(user, { name: 'Via A', roleIds: [roleA] });
  // would get it through reviewer, once the change adds that role
  agents.viaB = await h.newAgent(user, { name: 'Via B', roleIds: [roleB] });
  // has it by hand, whatever the roles
  agents.byHand = await h.newAgent(user, { name: 'By hand', ruleIds: [ruleId] });
  // engineer, but excluded this rule
  agents.excluded = await h.newAgent(user, {
    name: 'Excluded',
    roleIds: [roleA],
    excludedRuleIds: [ruleId],
  });
  // may use the project
  agents.inProject = await h.newAgent(user, { name: 'In project', projectIds: [project] });
});

afterAll(async () => {
  await h.stop();
});

const propose = async (
  over: { operation: 'create' | 'update'; targetId: number | null },
  proposed: { roleIds: Array<number>; projectId?: number | null },
): Promise<number> => {
  const { default: LibraryChange } = await import('../database/models/LibraryChange');
  const fields = {
    name: 'Commit standard',
    description: 'How to commit',
    content: 'Commit small.',
    trigger: ALWAYS as never,
    roleIds: [roleA],
    projectId: null,
  };
  const change = await LibraryChange.create({
    userId: user,
    kind: 'rule',
    ...over,
    base: over.operation === 'create' ? null : fields,
    proposed: { ...fields, ...proposed },
    changedFields: ['roleIds'],
    reason: 'Change who gets it',
  });
  return change.id;
};

const reachOf = async (id: number, as = user): Promise<{ status: number; reach: ChangeReach }> => {
  const response = await h.api(as, 'GET', `/api/v1/library-changes/${id}/reach`);
  return { status: response.status, reach: response.json };
};

const names = (list: ChangeReach['after'] | null): Array<string> | null =>
  list === null ? null : list.map((agent) => agent.name);

describe('who a rule change reaches', () => {
  test('an update swaps the roles: before is the Used-by list, after is the proposed roles plus those by hand', async () => {
    const id = await propose({ operation: 'update', targetId: ruleId }, { roleIds: [roleB] });
    const { status, reach } = await reachOf(id);
    expect(status).toBe(200);
    expect(names(reach.before)).toEqual(['By hand', 'Via A']);
    expect(names(reach.after)).toEqual(['By hand', 'Via B']);
  });

  test('a create has no before, and an exclusion made for another rule does not hold it back', async () => {
    const id = await propose({ operation: 'create', targetId: null }, { roleIds: [roleA] });
    const { reach } = await reachOf(id);
    expect(reach.before).toBeNull();
    expect(names(reach.after)).toEqual(['Excluded', 'Via A']);
  });

  test('moving a rule into a project reaches the agents that may use the project, by no role', async () => {
    const id = await propose(
      { operation: 'update', targetId: ruleId },
      { roleIds: [], projectId: project },
    );
    const { reach } = await reachOf(id);
    expect(names(reach.before)).toEqual(['By hand', 'Via A']);
    expect(reach.after).toEqual([
      { id: agents.inProject, name: 'In project', byHand: false, viaRoles: [] },
    ]);
  });

  test("another user's change is not found, and a change of another kind has no reach", async () => {
    const id = await propose({ operation: 'update', targetId: ruleId }, { roleIds: [roleB] });
    const stranger = await h.newUser();
    expect((await reachOf(id, stranger)).status).toBe(404);
    const { default: LibraryChange } = await import('../database/models/LibraryChange');
    const role = await LibraryChange.create({
      userId: user,
      kind: 'role',
      operation: 'update',
      targetId: roleA,
      base: { name: 'engineer', description: '' } as never,
      proposed: { name: 'engineer', description: 'x' } as never,
      changedFields: ['description'],
      reason: 'x',
    });
    expect((await reachOf(role.id)).status).toBe(404);
  });
});
