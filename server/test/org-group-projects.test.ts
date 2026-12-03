import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Projects linked to org groups over REST and through the real database (harness.ts). High tier
 * (authorization): a project linked to a group may be used by every agent whose seat is in it, by
 * the same checks a hand-attached project passes (projects/agentAccess.ts is the one definition),
 * and by no one once the seat, the link or the group is gone.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ measureTokens: async (texts) => texts.map((text) => text.length) });
});

afterAll(async () => {
  await h.stop();
});

const API = '/api/v1';

interface World {
  user: number;
  // the project linked to the group, and one that never is
  linked: number;
  other: number;
  group: number;
  // an agent with a seat in no group yet, and one attached to `linked` by hand
  member: number;
  memberSeat: number;
  manual: number;
  manualSeat: number;
}

const worldOf = async (): Promise<World> => {
  const user = await h.newUser();
  const linked = (await h.newHubProject(user, 'Linked')).id;
  const other = (await h.newHubProject(user, 'Other')).id;
  const member = await h.newAgent(user, { name: 'Member' });
  const manual = await h.newAgent(user, { name: 'Manual', projectIds: [linked] });
  const memberSeat = await h.newSeat(user, member);
  const manualSeat = await h.newSeat(user, manual);
  const group = (await h.api(user, 'POST', `${API}/org/groups`, { name: 'Software' })).json
    .id as number;
  return { user, linked, other, group, member, memberSeat, manual, manualSeat };
};

const linkProject = async (w: World, add: Array<number>, remove: Array<number> = []) =>
  h.api(w.user, 'PUT', `${API}/org/groups/projects`, {
    groupIds: [w.group],
    changes: { projects: { add, remove } },
  });

const assign = async (w: World, seatIds: Array<number>, groupId: number | null) =>
  h.api(w.user, 'POST', `${API}/org/groups/assign`, { seatIds, groupId });

// What reads an agent's access to a project, as [may launch, in the launch list, in the project's
// agent list, passes the access check recon and consult use].
const accessOf = async (w: World, agentId: number, projectId: number): Promise<Array<boolean>> => {
  const { resolveLaunchProject, launchableProjects } = await import('../modules/projects/launch');
  const { agentMayUseProject } = await import('../modules/projects/agentAccess');
  const launches = await resolveLaunchProject(w.user, agentId, projectId).then(
    () => true,
    () => false,
  );
  const listed = (await launchableProjects(w.user, [agentId])).get(agentId)?.ready ?? [];
  const agents = (await h.api(w.user, 'GET', `${API}/projects/${projectId}/agents`)).json as Array<{
    id: number;
  }>;
  return [
    launches,
    listed.some((project) => project.projectId === projectId),
    agents.some((agent) => agent.id === agentId),
    await agentMayUseProject(w.user, agentId, projectId),
  ];
};

const agentRow = async (w: World, agentId: number): Promise<Record<string, unknown>> =>
  ((await h.api(w.user, 'GET', `${API}/agents`)).json as Array<Record<string, unknown>>).find(
    (row) => row['id'] === agentId,
  ) ?? {};

describe('projects linked to org groups', () => {
  // High tier. Bug caught: a group link that does nothing for an agent in the group (so the owner's
  // link is a lie), or one that reaches an agent outside the group or a project that was not linked;
  // a site that still reads only the hand-attached links (launch, the launch list, the project's
  // agent list); the agent's row hiding where the project comes from; the hand-attached list
  // (projectIds, which the agent editor saves) polluted with the group's projects.
  test('an agent in the group gets the project every way a hand-attached one does', async () => {
    const w = await worldOf();
    expect(await accessOf(w, w.member, w.linked)).toEqual([false, false, false, false]);

    const linked = await linkProject(w, [w.linked]);
    expect(linked.status).toBe(200);
    expect(linked.json.groups).toMatchObject([{ id: w.group, projectIds: [w.linked] }]);
    // nobody sits in the group yet, so no agent's projects changed
    expect(linked.json.agents).toEqual([]);

    const moved = await assign(w, [w.memberSeat], w.group);
    expect(moved.status).toBe(200);
    expect(moved.json.seats).toMatchObject([{ id: w.memberSeat, groupId: w.group }]);
    expect(moved.json.agents).toMatchObject([
      {
        id: w.member,
        projectIds: [],
        groupProjects: [{ projectId: w.linked, groupId: w.group, groupName: 'Software' }],
        live: false,
      },
    ]);

    expect(await accessOf(w, w.member, w.linked)).toEqual([true, true, true, true]);
    expect(await accessOf(w, w.member, w.other)).toEqual([false, false, false, false]);
    expect(await accessOf(w, w.manual, w.linked)).toEqual([true, true, true, true]);
    expect(await agentRow(w, w.member)).toMatchObject({
      projectIds: [],
      groupProjects: [{ projectId: w.linked, groupId: w.group, groupName: 'Software' }],
    });
    const chart = (await h.api(w.user, 'GET', `${API}/org`)).json;
    expect(chart.groups).toMatchObject([{ id: w.group, projectIds: [w.linked] }]);
  });

  // High tier. Bug caught: an agent that joins after the link not getting the project (the link
  // would be a snapshot, not live); an agent that leaves keeping it; leaving not answering the
  // agent's row, so a client keeps showing the project.
  test('an agent that joins later gets the project, and loses it when its seat leaves', async () => {
    const w = await worldOf();
    await linkProject(w, [w.linked]);
    await assign(w, [w.manualSeat], w.group);

    const joined = await assign(w, [w.memberSeat], w.group);
    expect(joined.json.agents.map((row: { id: number }) => row.id)).toEqual([w.member]);
    expect(await accessOf(w, w.member, w.linked)).toEqual([true, true, true, true]);

    const left = await assign(w, [w.memberSeat], null);
    expect(left.json.agents).toMatchObject([{ id: w.member, groupProjects: [] }]);
    expect(await accessOf(w, w.member, w.linked)).toEqual([false, false, false, false]);

    // into another group with no link: still no
    const gaming = (await h.api(w.user, 'POST', `${API}/org/groups`, { name: 'Gaming' })).json
      .id as number;
    await assign(w, [w.memberSeat], gaming);
    expect(await accessOf(w, w.member, w.linked)).toEqual([false, false, false, false]);
  });

  // High tier. Bug caught: an unlink that leaves access behind; an unlink that takes a hand-attached
  // link of the same project with it, or answers an agent whose projects did not change.
  test('removing the link takes the project away, and keeps one attached by hand', async () => {
    const w = await worldOf();
    await linkProject(w, [w.linked]);
    await assign(w, [w.memberSeat, w.manualSeat], w.group);

    const removed = await linkProject(w, [], [w.linked]);
    expect(removed.status).toBe(200);
    expect(removed.json.groups).toMatchObject([{ id: w.group, projectIds: [] }]);
    // Manual keeps the project it has by hand: its projects did not change
    expect(removed.json.agents).toMatchObject([{ id: w.member, groupProjects: [] }]);
    expect(removed.json.agents).toHaveLength(1);
    expect(await accessOf(w, w.member, w.linked)).toEqual([false, false, false, false]);
    expect(await accessOf(w, w.manual, w.linked)).toEqual([true, true, true, true]);
    expect(await agentRow(w, w.manual)).toMatchObject({
      projectIds: [w.linked],
      groupProjects: [],
    });
  });

  // High tier. Bug caught: a group delete that leaves its links alive (an orphan row a later group
  // could never reach, or one the access check still reads), a delete that does not answer the
  // agents that lost the project, or one that strips an agent that has the project by hand.
  test('deleting the group takes the project away, and keeps one attached by hand', async () => {
    const w = await worldOf();
    await linkProject(w, [w.linked]);
    await assign(w, [w.memberSeat, w.manualSeat], w.group);
    expect(await accessOf(w, w.member, w.linked)).toEqual([true, true, true, true]);

    const deleted = await h.api(w.user, 'DELETE', `${API}/org/groups/${w.group}`);
    expect(deleted.status).toBe(200);
    expect(deleted.json.agents).toMatchObject([{ id: w.member, groupProjects: [] }]);
    expect(deleted.json.agents).toHaveLength(1);
    expect(await accessOf(w, w.member, w.linked)).toEqual([false, false, false, false]);
    expect(await accessOf(w, w.manual, w.linked)).toEqual([true, true, true, true]);
    const { default: OrgGroupProject } = await import('../database/models/OrgGroupProject');
    expect(await OrgGroupProject.count({ where: { userId: w.user } })).toBe(0);
  });

  // High tier. Bug caught: deleting a project leaving its group link, or an agent's seat being
  // deleted leaving it a project.
  test('deleting the project or the seat takes the access away', async () => {
    const w = await worldOf();
    await linkProject(w, [w.linked, w.other]);
    await assign(w, [w.memberSeat], w.group);
    expect(await accessOf(w, w.member, w.other)).toEqual([true, true, true, true]);

    // the answer carries the row of the agent that lost the project with its seat
    const removed = await h.api(w.user, 'DELETE', `${API}/org/seats/${w.memberSeat}`);
    expect(removed.status).toBe(200);
    expect(removed.json.agents).toMatchObject([{ id: w.member, groupProjects: [] }]);
    expect(await accessOf(w, w.member, w.linked)).toEqual([false, false, false, false]);

    await assign(w, [w.manualSeat], w.group);
    expect((await h.api(w.user, 'DELETE', `${API}/projects/${w.other}`)).status).toBeLessThan(300);
    const { default: OrgGroupProject } = await import('../database/models/OrgGroupProject');
    expect(
      (await OrgGroupProject.findAll({ where: { userId: w.user } })).map((link) => link.projectId),
    ).toEqual([w.linked]);
  });

  // High tier. Bug caught: a write that touches a group or project of another user (a link across
  // owners, or a probe that tells another user's id from a missing one), a request that applies the
  // part of its ids that are the caller's, and an answer that leaks another user's agent.
  test("refuses another user's group and project, and applies nothing", async () => {
    const w = await worldOf();
    const stranger = await h.newUser();
    const theirProject = (await h.newHubProject(stranger, 'Theirs')).id;
    const theirGroup = (await h.api(stranger, 'POST', `${API}/org/groups`, { name: 'Theirs' })).json
      .id as number;
    const missing = 2_000_000_000;
    const put = async (groupIds: Array<number>, add: Array<number>, remove: Array<number> = []) =>
      h.api(w.user, 'PUT', `${API}/org/groups/projects`, {
        groupIds,
        changes: { projects: { add, remove } },
      });

    const foreignProject = await put([w.group], [w.linked, theirProject]);
    const missingProject = await put([w.group], [w.linked, missing]);
    expect([foreignProject.status, foreignProject.json.error]).toEqual([
      404,
      `No such project: ${theirProject}`,
    ]);
    expect([missingProject.status, missingProject.json.error]).toEqual([
      404,
      `No such project: ${missing}`,
    ]);
    const foreignGroup = await put([w.group, theirGroup], [w.linked]);
    const missingGroup = await put([w.group, missing], [w.linked]);
    expect([foreignGroup.status, foreignGroup.json.error]).toEqual([
      404,
      `No such group: ${theirGroup}`,
    ]);
    expect([missingGroup.status, missingGroup.json.error]).toEqual([
      404,
      `No such group: ${missing}`,
    ]);
    expect((await put([w.group], [], [theirProject])).status).toBe(404);
    // nothing was written: not the caller's own project in the same request either
    const { default: OrgGroupProject } = await import('../database/models/OrgGroupProject');
    expect(await OrgGroupProject.count({ where: { userId: [w.user, stranger] } })).toBe(0);

    // the stranger cannot link the caller's project to their own group, or write the caller's group
    const theirs = (id: number, projectId: number) =>
      h.api(stranger, 'PUT', `${API}/org/groups/projects`, {
        groupIds: [id],
        changes: { projects: { add: [projectId], remove: [] } },
      });
    expect((await theirs(theirGroup, w.linked)).status).toBe(404);
    expect((await theirs(w.group, theirProject)).status).toBe(404);
    expect(await OrgGroupProject.count({ where: { userId: [w.user, stranger] } })).toBe(0);
  });

  // Medium tier. Bug caught: a body that is not the contract's (extra keys, an empty group list, an
  // id on both sides, a non-number) accepted; the same request twice changing anything or answering
  // differently; the groups answered out of id order.
  test('validates the body and is idempotent', async () => {
    const w = await worldOf();
    const second = (await h.api(w.user, 'POST', `${API}/org/groups`, { name: 'Gaming' })).json
      .id as number;
    const bad = async (body: unknown): Promise<number> =>
      (await h.api(w.user, 'PUT', `${API}/org/groups/projects`, body)).status;
    const changes = { projects: { add: [w.linked], remove: [] } };
    expect(await bad({ groupIds: [], changes })).toBe(400);
    expect(
      await bad({ groupIds: [w.group], changes: { projects: { add: [1], remove: [1] } } }),
    ).toBe(400);
    expect(await bad({ groupIds: [w.group], changes: {} })).toBe(400);
    expect(await bad({ groupIds: [w.group], changes, extra: true })).toBe(400);
    expect(await bad({ groupIds: ['x'], changes })).toBe(400);
    expect(await bad({ groupIds: [w.group] })).toBe(400);

    const body = { groupIds: [second, w.group], changes };
    const first = await h.api(w.user, 'PUT', `${API}/org/groups/projects`, body);
    const again = await h.api(w.user, 'PUT', `${API}/org/groups/projects`, body);
    expect(first.status).toBe(200);
    expect(first.json.groups.map((group: { id: number }) => group.id)).toEqual(
      [w.group, second].sort((a, b) => a - b),
    );
    expect(again.json).toEqual(first.json);
    expect(
      first.json.groups.every(
        (group: { projectIds: Array<number> }) => group.projectIds[0] === w.linked,
      ),
    ).toBe(true);
  });

  // High tier. Bug caught: the agent's view mixing the group's projects into projectIds, which the
  // agent editor and write_agent replace as a whole, so saving the agent unchanged would attach the
  // group's projects by hand and keep them after the group link goes.
  test('the agent view keeps the hand-attached projects apart from the group projects', async () => {
    const w = await worldOf();
    await linkProject(w, [w.linked]);
    await assign(w, [w.manualSeat], w.group);
    const { findAgent } = await import('../modules/library/agents');
    const view = await findAgent(w.user, w.manual);
    expect(view.projectIds).toEqual([w.linked]);
    expect(view.groupProjects).toEqual([
      { projectId: w.linked, groupId: w.group, groupName: 'Software' },
    ]);
    const { agentProjectIds, projectAgentIds } = await import('../modules/projects/agentAccess');
    expect(await agentProjectIds(w.user, w.manual)).toEqual([w.linked]);
    expect(await projectAgentIds(w.user, w.linked)).toEqual([w.manual]);
  });

  // High tier. Bug caught: a scheduled job refused for an agent that may launch in the project
  // through its group (the job would start nothing), or accepted once the seat has left, and a plan
  // in the group's project hidden from read_plan for the agent that may use the project.
  test('scheduled jobs and plan reads follow the same access', async () => {
    const w = await worldOf();
    const { readPlanAs } = await import('../modules/board/agentReads');
    const plan = (
      await h.api(w.user, 'POST', `${API}/plans`, { title: 'Pool', projectId: w.linked })
    ).json.id as number;
    const job = async () =>
      h.api(w.user, 'POST', `${API}/scheduled-jobs`, {
        name: 'Stale branches',
        agentId: w.member,
        projectId: w.linked,
        brief: 'Look for stale branches.',
        schedule: { kind: 'daily', time: '09:00' },
        timeZone: 'Europe/London',
      });
    const reads = async (): Promise<boolean> =>
      readPlanAs(w.user, w.member, plan).then(
        () => true,
        () => false,
      );

    expect([(await job()).status, await reads()]).toEqual([400, false]);
    await linkProject(w, [w.linked]);
    await assign(w, [w.memberSeat], w.group);
    expect([(await job()).status, await reads()]).toEqual([201, true]);
    await assign(w, [w.memberSeat], null);
    expect([(await job()).status, await reads()]).toEqual([400, false]);
  });
});
