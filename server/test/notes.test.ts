import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import Agent from '../database/models/Agent';
import Rule from '../database/models/Rules';
import Runbook from '../database/models/Runbook';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Agent notes (server/modules/notes/, card #233): the audience query, the budget, the expiry
 * pass, the count worker's part, and the REST endpoints, through the real HTTP layer and a real
 * database (harness.ts). Run with the compose stack up: see the harness header.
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

/*
 * Runs the count worker's pass on the notes alone. measureMissing walks every unmeasured row of
 * the file's database, and every test here leaves agents behind, so late in the file one pass
 * measured dozens of agents and overran the suite's 1 second limit under load; the test body then
 * ran on after afterAll had stopped the hub (a refused fetch, a closed connection). The other
 * rows go in the pass's own skip set, so the notes' part of the pass runs as the worker runs it.
 * A note that fails to measure fails the test here: the pass itself only logs it.
 */
const measureNotes = async (): Promise<void> => {
  const { measureMissing } = await import('../modules/library/tokenCounts');
  const otherRows = new Set([
    ...(await Agent.findAll({ attributes: ['id'] })).map((row) => `agents:${row.id}`),
    ...(await Rule.findAll({ attributes: ['id'] })).map((row) => `rules:${row.id}`),
    ...(await Runbook.findAll({ attributes: ['id'] })).map((row) => `runbooks:${row.id}`),
  ]);
  const { failed } = await measureMissing(otherRows);
  expect(failed).toEqual([]);
};

const DAY_MS = 86_400_000;
const past = (): string => new Date(Date.now() - DAY_MS).toISOString();
const future = (): string => new Date(Date.now() + DAY_MS).toISOString();

const noteBody = (agentId: number, extra: object = {}): object => ({
  agentId,
  title: `Note ${crypto.randomUUID().slice(0, 8)}`,
  readWhen: 'Read when testing',
  body: 'Remember this.',
  trigger: 'RELEVANCE',
  ...extra,
});

const createNote = async (
  user: number,
  agentId: number,
  extra: object = {},
  status = 201,
): Promise<Json> => {
  const res = await h.api(user, 'POST', '/api/v1/notes', noteBody(agentId, extra));
  expect(res.status).toBe(status);
  return res.json;
};

// A world: one user with a viewing agent, another agent of the same user, two roles and two
// projects, and a stranger with an agent and an every-agent note of their own.
const world = async (): Promise<{
  user: number;
  viewer: number;
  peer: number;
  holding: number;
  other: number;
  roleA: number;
  roleB: number;
  p1: number;
  p2: number;
}> => {
  // the seeds share no state, so they are made together: one request's wait is not added to the
  // next's, which keeps a test inside the suite's 1 second limit when the machine is loaded
  const [user, other] = await Promise.all([h.newUser(), h.newUser()]);
  await Promise.all([h.newAccount(user), h.newAccount(other)]);
  const [roleA, roleB, p1, p2] = await Promise.all([
    h.newRole(user, 'A'),
    h.newRole(user, 'B'),
    h.newProject(user, 'One'),
    h.newProject(user, 'Two'),
  ]);
  const [viewer, peer, holding] = await Promise.all([
    // holds roleA
    h.newAgent(user, { name: 'Viewer', roleIds: [roleA] }),
    // holds nothing
    h.newAgent(user, { name: 'Peer' }),
    // holds roleB only
    h.newAgent(user, { name: 'Holding', roleIds: [roleB] }),
  ]);
  return {
    user,
    viewer,
    peer,
    holding,
    other,
    roleA,
    roleB,
    p1,
    p2,
  };
};

describe('audience query', () => {
  type Seed = Awaited<ReturnType<typeof world>>;
  let w: Seed;
  let audience: typeof import('../modules/notes/audience');

  beforeAll(async () => {
    w = await world();
    audience = await import('../modules/notes/audience');
  });

  const seen = async (
    noteId: number,
    agentId: number,
    projectId: number | null,
  ): Promise<boolean> => {
    const result = await audience.findAudienceNotes({ userId: w.user, agentId, projectId });
    if (!result.ok) throw result.error;
    const ofAgents = await audience.findAudienceNotesForAgents({
      userId: w.user,
      agentIds: [agentId],
      projectId,
    });
    if (!ofAgents.ok) throw ofAgents.error;
    const single = result.value.some((note) => note.id === noteId);
    expect(ofAgents.value.get(agentId)?.some((note) => note.id === noteId)).toBe(single);
    return single;
  };

  // each case makes its own note; `by` is the agent that owns it, `roles` the roles it is shared with
  interface Case {
    name: string;
    by: keyof Pick<Seed, 'viewer' | 'peer' | 'holding'>;
    note: (s: Seed) => object;
    // who looks, from which project, and whether the note is in that session's audience
    looks: Array<
      [
        viewer: keyof Pick<Seed, 'viewer' | 'peer' | 'holding'>,
        project: 'p1' | 'p2' | null,
        seen: boolean,
      ]
    >;
  }

  // Bug caught (High tier, authorization): a note reaching a session it must not (a private note
  // read by another agent, a project's note leaking into another project, an archived or expired
  // note still loaded), or one withheld from a session that must have it.
  const cases: Array<Case> = [
    {
      name: "an agent's own private note is seen by it, and never by another agent",
      by: 'viewer',
      note: () => ({ share: 'none' }),
      looks: [
        ['viewer', null, true],
        ['peer', null, false],
        ['holding', null, false],
      ],
    },
    {
      name: 'a role-shared note is seen by agents holding the role, the owner included, and no other',
      by: 'peer',
      note: (s) => ({ share: 'role', roleIds: [s.roleA] }),
      looks: [
        ['viewer', null, true],
        ['holding', null, false],
        ['peer', null, true],
      ],
    },
    {
      name: 'an every-agent note is seen by all the same user agents',
      by: 'peer',
      note: () => ({ share: 'all' }),
      looks: [
        ['viewer', null, true],
        ['holding', null, true],
        ['peer', null, true],
      ],
    },
    {
      name: "a project note is seen only in that project's sessions",
      by: 'viewer',
      note: (s) => ({ projectIds: [s.p1] }),
      looks: [
        ['viewer', 'p1', true],
        ['viewer', 'p2', false],
        ['viewer', null, false],
      ],
    },
    {
      name: 'a global note is seen in every project and in a session with none',
      by: 'viewer',
      note: () => ({ projectIds: [] }),
      looks: [
        ['viewer', 'p1', true],
        ['viewer', 'p2', true],
        ['viewer', null, true],
      ],
    },
    {
      name: 'a note of a set of projects is seen in a session of any project in the set, and by none outside it or with no project',
      by: 'viewer',
      note: (s) => ({ projectIds: [s.p1, s.p2] }),
      looks: [
        ['viewer', 'p1', true],
        ['viewer', 'p2', true],
        ['viewer', null, false],
      ],
    },
    {
      name: 'a note of a set that leaves a project out is not seen in that project',
      by: 'viewer',
      note: (s) => ({ projectIds: [s.p2] }),
      looks: [
        ['viewer', 'p1', false],
        ['viewer', 'p2', true],
      ],
    },
    {
      name: 'a note whose expiry is still ahead is seen',
      by: 'viewer',
      note: () => ({ expiresAt: future() }),
      looks: [['viewer', null, true]],
    },
    {
      name: 'a note past its expiry is not seen even before the expiry pass archives it',
      by: 'viewer',
      note: () => ({ expiresAt: past() }),
      looks: [['viewer', null, false]],
    },
  ];

  test.each(cases)('$name', async ({ by, note, looks }) => {
    const created = await createNote(w.user, w[by], note(w));
    for (const [viewer, project, expected] of looks) {
      expect([
        viewer,
        project,
        await seen(created.id, w[viewer], project === null ? null : w[project]),
      ]).toEqual([viewer, project, expected]);
    }
  });

  test('an archived note is seen by no one, and is seen again once restored', async () => {
    const created = await createNote(w.user, w.viewer, { share: 'all' });
    expect((await h.api(w.user, 'POST', `/api/v1/notes/${created.id}/archive`)).status).toBe(200);
    expect(await seen(created.id, w.viewer, null)).toBe(false);
    expect(await seen(created.id, w.peer, null)).toBe(false);
    expect((await h.api(w.user, 'POST', `/api/v1/notes/${created.id}/restore`)).status).toBe(200);
    expect(await seen(created.id, w.peer, null)).toBe(true);
  });

  test('a role-shared note is gone from an agent the moment the role is removed from it', async () => {
    const created = await createNote(w.user, w.peer, { share: 'role', roleIds: [w.roleA] });
    expect(await seen(created.id, w.viewer, null)).toBe(true);
    const { default: AgentRole } = await import('../database/models/AgentRole');
    await AgentRole.destroy({ where: { agentId: w.viewer, roleId: w.roleA } });
    expect(await seen(created.id, w.viewer, null)).toBe(false);
    await AgentRole.create({ agentId: w.viewer, roleId: w.roleA, userId: w.user });
    expect(await seen(created.id, w.viewer, null)).toBe(true);
    // deleting the role itself ends the sharing too
    expect((await h.api(w.user, 'DELETE', `/api/v1/roles/${w.roleA}`)).status).toBe(204);
    expect(await seen(created.id, w.viewer, null)).toBe(false);
  });

  test("another user's every-agent note is never seen", async () => {
    const theirAgent = await h.newAgent(w.other, { name: 'Theirs' });
    const theirs = await createNote(w.other, theirAgent, { share: 'all' });
    expect(await seen(theirs.id, w.viewer, null)).toBe(false);
  });
});

describe('budget use', () => {
  // Bug caught (High tier, economy): the always-on budget counting notes the session does not
  // load, missing ones it does, counting a RELEVANCE note, applying a project's override to
  // another project, or reporting use as complete while a header is not measured.
  test("used tokens are the summed header tokens of the always-on notes a session loads, and a project's override replaces the hub budget for that project only", async () => {
    const w = await world();
    const alwaysOn = (title: string, extra: object = {}): Promise<Json> =>
      createNote(w.user, w.viewer, { trigger: 'ALWAYS', title, ...extra });
    // made together (see world): the notes are independent, and a test that waits on each request
    // in turn overruns the 1 second limit on a loaded machine
    const [archived] = await Promise.all([
      alwaysOn('Archived'),
      alwaysOn('Own'),
      createNote(w.user, w.peer, {
        trigger: 'ALWAYS',
        title: 'Shared by role',
        share: 'role',
        roleIds: [w.roleA],
      }),
      createNote(w.user, w.peer, {
        trigger: 'ALWAYS',
        title: 'Everyone',
        share: 'all',
      }),
      alwaysOn('In one', { projectIds: [w.p1] }),
      // not loaded: another agent's private note, a RELEVANCE note, another project's
      createNote(w.user, w.peer, { trigger: 'ALWAYS', title: 'Private to peer' }),
      alwaysOn('Relevance only', { trigger: 'RELEVANCE' }),
      alwaysOn('Elsewhere', { projectIds: [w.p2] }),
    ]);
    // not loaded: an archived one
    await h.api(w.user, 'POST', `/api/v1/notes/${archived.id}/archive`);
    // unmeasured until the worker has run
    const query = (project: number | 'none'): string =>
      `/api/v1/notes/budget?agentId=${w.viewer}&projectId=${project}`;
    expect((await h.api(w.user, 'GET', query(w.p1))).json).toMatchObject({
      usedTokens: 0,
      unmeasuredNotes: 4,
      alwaysOnNotes: 4,
    });

    await measureNotes();
    const header = (title: string): number => `- **${title}**: Read when testing`.length;
    const globalNotes = header('Own') + header('Shared by role') + header('Everyone');
    const [inProject, withoutProject] = await Promise.all([
      h.api(w.user, 'GET', query(w.p1)),
      h.api(w.user, 'GET', query('none')),
    ]);
    expect(inProject.json).toEqual({
      budgetTokens: 2000,
      budgetSource: 'hub',
      usedTokens: globalNotes + header('In one'),
      unmeasuredNotes: 0,
      alwaysOnNotes: 4,
    });
    expect(withoutProject.json.usedTokens).toBe(globalNotes);

    const override = await h.api(w.user, 'PUT', `/api/v1/notes/budget/projects/${w.p1}`, {
      tokens: 77,
    });
    expect(override.json).toEqual({ projectId: w.p1, tokens: 77 });
    const [overridden, other] = await Promise.all([
      h.api(w.user, 'GET', query(w.p1)),
      h.api(w.user, 'GET', query(w.p2)),
    ]);
    expect(overridden.json).toMatchObject({ budgetTokens: 77, budgetSource: 'project' });
    expect(other.json).toMatchObject({ budgetTokens: 2000, budgetSource: 'hub' });
    // the hub-wide budget is a hub setting, and the override is removable
    await h.api(w.user, 'PATCH', '/api/v1/settings', { noteBudgetTokens: 500 });
    await h.api(w.user, 'PUT', `/api/v1/notes/budget/projects/${w.p1}`, { tokens: null });
    expect((await h.api(w.user, 'GET', query(w.p1))).json).toMatchObject({
      budgetTokens: 500,
      budgetSource: 'hub',
    });
    await h.api(w.user, 'PATCH', '/api/v1/settings', { noteBudgetTokens: null });
  });
});

describe('budget overview', () => {
  // Bug caught (High tier, authorization): the overview listing another user's agents or projects,
  // or counting their notes toward the caller's agents.
  test("never returns another user's agents or projects", async () => {
    const w = await world();
    const [strangerAgent, strangerProject] = await Promise.all([
      h.newAgent(w.other, { name: 'Stranger agent' }),
      h.newProject(w.other, 'Stranger project'),
    ]);
    await createNote(w.other, strangerAgent, {
      trigger: 'ALWAYS',
      title: 'Stranger everyone',
      share: 'all',
      projectIds: [strangerProject],
    });
    const res = await h.api(w.user, 'GET', '/api/v1/notes/budget/overview');
    expect(res.status).toBe(200);
    const rows: Array<Json> = res.json;
    expect(rows.some((row) => row.agentId === strangerAgent)).toBe(false);
    expect(rows.some((row) => row.projectId === strangerProject)).toBe(false);
    const ownAgents = new Set([w.viewer, w.peer, w.holding]);
    expect(rows.every((row) => ownAgents.has(row.agentId))).toBe(true);
  });

  // Bug caught (Medium tier, contract): the page's per-agent numbers drifting from the single-pair
  // route the agent tools' rule is built on, or a (agent, project) pair missing from the answer.
  test('answers every agent in every project and in none, each as the single-pair route does', async () => {
    const w = await world();
    await Promise.all([
      createNote(w.user, w.viewer, { trigger: 'ALWAYS', title: 'Own' }),
      createNote(w.user, w.peer, { trigger: 'ALWAYS', title: 'Everyone', share: 'all' }),
      createNote(w.user, w.viewer, { trigger: 'ALWAYS', title: 'In one', projectIds: [w.p1] }),
    ]);
    await measureNotes();
    await h.api(w.user, 'PUT', `/api/v1/notes/budget/projects/${w.p1}`, { tokens: 77 });
    const res = await h.api(w.user, 'GET', '/api/v1/notes/budget/overview');
    expect(res.status).toBe(200);
    const rows: Array<Json> = res.json;
    expect(rows).toHaveLength(3 * 3);
    await Promise.all(
      rows.map(async (row) => {
        const { agentId, projectId, ...use } = row;
        const single = await h.api(
          w.user,
          'GET',
          `/api/v1/notes/budget?agentId=${agentId}&projectId=${projectId ?? 'none'}`,
        );
        expect(use).toEqual(single.json);
      }),
    );
    const viewerInOne = rows.find((row) => row.agentId === w.viewer && row.projectId === w.p1);
    expect(viewerInOne).toMatchObject({
      budgetTokens: 77,
      budgetSource: 'project',
      alwaysOnNotes: 3,
    });
  });
});

describe('budget overview queries', () => {
  // Bug caught (Medium tier, load): the overview running a query per (agent, project) pair, so the
  // Budget tab's one call grows with agents x projects; also the in-memory audience rule drifting
  // from the audience query for a role-shared note.
  test('the query count does not grow with agents and projects, and role-shared notes count', async () => {
    const { sequelize } = await import('../database/models');
    const w = await world();
    await createNote(w.user, w.peer, {
      trigger: 'ALWAYS',
      title: 'Role shared',
      share: 'role',
      roleIds: [w.roleA],
    });
    await measureNotes();
    const queriesOfOverview = async (): Promise<number> => {
      let count = 0;
      const hookName = `count-${crypto.randomUUID()}`;
      sequelize.addHook('afterQuery', hookName, () => {
        count += 1;
      });
      try {
        const res = await h.api(w.user, 'GET', '/api/v1/notes/budget/overview');
        expect(res.status).toBe(200);
        const viewerRow = (res.json as Array<Json>).find(
          (row) => row.agentId === w.viewer && row.projectId === null,
        );
        const holdingRow = (res.json as Array<Json>).find(
          (row) => row.agentId === w.holding && row.projectId === null,
        );
        expect(viewerRow?.alwaysOnNotes).toBe(1);
        expect(holdingRow?.alwaysOnNotes).toBe(0);
      } finally {
        sequelize.removeHook('afterQuery', hookName);
      }
      return count;
    };
    const small = await queriesOfOverview();
    await Promise.all([
      h.newAgent(w.user, { name: 'Extra one' }),
      h.newAgent(w.user, { name: 'Extra two' }),
      h.newProject(w.user, 'Extra project one'),
      h.newProject(w.user, 'Extra project two'),
    ]);
    expect(await queriesOfOverview()).toBe(small);
  });
});

describe('budget use and the audience query', () => {
  // Bug caught (High tier, the always-on budget): budgetBulk.ts, the one computation of the use,
  // applying the audience rule in memory differently from the audience query that loads the notes
  // (role-shared, global, project, expired, archived, another agent's private note, an override).
  test('the use of every agent in every project is the audience query’s always-on notes', async () => {
    const { findAudienceNotes } = await import('../modules/notes/audience');
    const { noteBudgetUses } = await import('../modules/notes/budgetBulk');
    const w = await world();
    const archived = await createNote(w.user, w.viewer, { trigger: 'ALWAYS', title: 'Archived' });
    await Promise.all([
      createNote(w.user, w.viewer, { trigger: 'ALWAYS', title: 'Own' }),
      createNote(w.user, w.peer, { trigger: 'ALWAYS', title: 'Private of peer' }),
      createNote(w.user, w.peer, { trigger: 'ALWAYS', title: 'Everyone', share: 'all' }),
      createNote(w.user, w.peer, {
        trigger: 'ALWAYS',
        title: 'Role A',
        share: 'role',
        roleIds: [w.roleA],
      }),
      createNote(w.user, w.peer, {
        trigger: 'ALWAYS',
        title: 'Role B in two',
        share: 'role',
        roleIds: [w.roleB],
        projectIds: [w.p2],
      }),
      createNote(w.user, w.viewer, { trigger: 'ALWAYS', title: 'In one', projectIds: [w.p1] }),
      createNote(w.user, w.peer, {
        trigger: 'ALWAYS',
        title: 'Set of two',
        share: 'all',
        projectIds: [w.p1, w.p2],
      }),
      createNote(w.user, w.viewer, { trigger: 'ALWAYS', title: 'Expiring', expiresAt: future() }),
      createNote(w.user, w.viewer, { trigger: 'RELEVANCE', title: 'Not always-on' }),
    ]);
    await h.api(w.user, 'POST', `/api/v1/notes/${archived.id}/archive`);
    await measureNotes();
    const scopes = [w.viewer, w.peer, w.holding].flatMap((agentId) =>
      [null, w.p1, w.p2].map((projectId) => ({ userId: w.user, agentId, projectId })),
    );
    // a moment after every expiry the notes above carry, so an expired one is judged too
    const later = new Date(Date.now() + 2 * DAY_MS);
    for (const now of [new Date(), later]) {
      const uses = await noteBudgetUses(w.user, scopes, now);
      if (!uses.ok) throw uses.error;
      for (const [position, scope] of scopes.entries()) {
        const audience = await findAudienceNotes(scope, { trigger: 'ALWAYS', now });
        if (!audience.ok) throw audience.error;
        expect(uses.value[position]).toMatchObject({
          alwaysOnNotes: audience.value.length,
          usedTokens: audience.value.reduce((sum, note) => sum + (note.headerTokens ?? 0), 0),
          unmeasuredNotes: audience.value.filter((note) => note.headerTokens === null).length,
        });
      }
    }
  });

  // Bug caught (High tier): a project override of 0 (Off) read as "no override" and replaced by the
  // hub-wide budget.
  test('an override of 0 is the project’s budget, not the hub-wide one', async () => {
    const w = await world();
    await h.api(w.user, 'PUT', `/api/v1/notes/budget/projects/${w.p1}`, { tokens: 0 });
    const res = await h.api(
      w.user,
      'GET',
      `/api/v1/notes/budget?agentId=${w.viewer}&projectId=${w.p1}`,
    );
    expect(res.json).toMatchObject({ budgetTokens: 0, budgetSource: 'project' });
  });
});

describe('expiry pass', () => {
  // Bug caught (High tier, data integrity): the pass archiving a note with no or a future expiry,
  // missing one that is due, or a restored note being archived again at the next pass.
  test('archives only the notes past their expiry, and the owner can restore one', async () => {
    const w = await world();
    const { archiveExpiredNotes } = await import('../modules/notes/expiry');
    // notes other tests left past their expiry are archived first, so this pass counts its own
    await archiveExpiredNotes();
    const due = await createNote(w.user, w.viewer, { expiresAt: future() });
    const later = await createNote(w.user, w.viewer, { expiresAt: future() });
    const never = await createNote(w.user, w.viewer);
    const { default: Note } = await import('../database/models/Note');
    await Note.update(
      { expiresAt: new Date(Date.now() - 1000) },
      { where: { id: due.id }, silent: true },
    );

    const pass = await archiveExpiredNotes();
    expect(pass).toEqual({ ok: true, value: { archived: 1 } });
    const state = async (id: number): Promise<Json> =>
      (await h.api(w.user, 'GET', `/api/v1/notes/${id}`)).json;
    expect((await state(due.id)).archivedAt).not.toBeNull();
    expect((await state(later.id)).archivedAt).toBeNull();
    expect((await state(never.id)).archivedAt).toBeNull();
    // a second pass finds nothing more to do
    expect(await archiveExpiredNotes()).toEqual({ ok: true, value: { archived: 0 } });

    const restored = await h.api(w.user, 'POST', `/api/v1/notes/${due.id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.json.archivedAt).toBeNull();
    expect(restored.json.expiresAt).toBeNull();
    expect(await archiveExpiredNotes()).toEqual({ ok: true, value: { archived: 0 } });
  });
});

describe('REST', () => {
  // Bug caught (High tier, data integrity): an edit made on a copy of a note that has since
  // changed overwriting the newer text, and a write that does not reach the owner's other clients.
  test('a stale version is refused naming the conflict, and every write pushes rowUpdated', async () => {
    const w = await world();
    const socket = h.connect(w.user);
    await socket.opened;
    const pushed = async (id: number, version: number): Promise<Json> =>
      socket.next(
        (message: Json) =>
          message.type === 'rowUpdated' &&
          message.kind === 'note' &&
          message.row.id === id &&
          message.row.version === version,
      );
    const created = await createNote(w.user, w.viewer, { title: 'First' });
    expect(created.version).toBe(1);
    expect((await pushed(created.id, 1)).row.title).toBe('First');

    const edit = (title: string, version: number): Promise<Awaited<ReturnType<Harness['api']>>> =>
      h.api(w.user, 'PUT', `/api/v1/notes/${created.id}`, {
        title,
        readWhen: 'Read when testing',
        body: 'Remember this.',
        trigger: 'RELEVANCE',
        version,
      });
    const second = await edit('Second', 1);
    expect(second.status).toBe(200);
    expect(second.json.version).toBe(2);
    expect((await pushed(created.id, 2)).row.title).toBe('Second');

    const stale = await edit('Lost edit', 1);
    expect(stale.status).toBe(409);
    expect(stale.json.error).toContain('version 1');
    expect(stale.json.error).toContain('version 2');
    expect(stale.json.current).toMatchObject({ id: created.id, title: 'Second', version: 2 });
    expect((await h.api(w.user, 'GET', `/api/v1/notes/${created.id}`)).json.title).toBe('Second');

    const archived = await h.api(w.user, 'POST', `/api/v1/notes/${created.id}/archive`);
    expect(archived.json.version).toBe(3);
    expect((await pushed(created.id, 3)).row.archivedAt).not.toBeNull();
    // a retried archive changes nothing: the same version, no second write
    expect((await h.api(w.user, 'POST', `/api/v1/notes/${created.id}/archive`)).json.version).toBe(
      3,
    );
    const restored = await h.api(w.user, 'POST', `/api/v1/notes/${created.id}/restore`);
    expect(restored.json).toMatchObject({ version: 4, archivedAt: null });
    expect((await pushed(created.id, 4)).row.archivedAt).toBeNull();
    await socket.close();
  });

  // Bug caught (High tier, data integrity): a check-then-write on the version that lets two edits
  // of the same version both land, the second silently overwriting the first.
  test('two simultaneous edits of one version: one lands, the other is a conflict', async () => {
    const w = await world();
    const created = await createNote(w.user, w.viewer);
    const edit = (title: string): Promise<Awaited<ReturnType<Harness['api']>>> =>
      h.api(w.user, 'PUT', `/api/v1/notes/${created.id}`, {
        title,
        readWhen: 'Read when testing',
        body: 'Remember this.',
        trigger: 'RELEVANCE',
        version: 1,
      });
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => edit(`Edit ${i}`)));
    expect(results.map((res) => res.status).toSorted()).toEqual([200, 409, 409, 409, 409, 409]);
    const landed = results.find((res) => res.status === 200);
    const stored = (await h.api(w.user, 'GET', `/api/v1/notes/${created.id}`)).json;
    expect(stored).toMatchObject({ version: 2, title: landed?.json.title });
  });

  // Bug caught (High tier, authorization): one user reading, editing, archiving, restoring or
  // listing another user's note (an IDOR), or learning that it exists.
  test("another user's note answers not found on every route, and is not listed", async () => {
    const w = await world();
    const mine = await createNote(w.user, w.viewer);
    const path = `/api/v1/notes/${mine.id}`;
    const edit = {
      title: 'Hijack',
      readWhen: 'Read when hijacking',
      body: 'x',
      trigger: 'ALWAYS',
      version: 1,
    };
    const attempts = [
      await h.api(w.other, 'GET', path),
      await h.api(w.other, 'PUT', path, edit),
      await h.api(w.other, 'POST', `${path}/archive`),
      await h.api(w.other, 'POST', `${path}/restore`),
      await h.api(w.other, 'GET', `/api/v1/notes/budget?agentId=${w.viewer}&projectId=none`),
      await h.api(w.other, 'PUT', `/api/v1/notes/budget/projects/${w.p1}`, { tokens: 1 }),
    ];
    expect(attempts.map((res) => res.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect(attempts[0]?.json).toEqual({ error: 'No such note' });
    expect((await h.api(w.other, 'GET', '/api/v1/notes?state=all')).json).toEqual({
      notes: [],
      nextBefore: null,
    });
    // and the owner's note is untouched
    expect((await h.api(w.user, 'GET', path)).json).toMatchObject({
      title: mine.title,
      version: 1,
      archivedAt: null,
    });
  });

  // Bug caught (High tier, untrusted input): a note stored with roles that do nothing, shared by
  // role with a role that is another user's, owned by another user's agent, or in another user's
  // project, and fields past their limits.
  test.each([
    ['a role share with no role', { share: 'role', roleIds: [] }, 'roleIds'],
    ['roles on a note that is not role-shared', { share: 'all', roleIds: [1] }, 'roleIds'],
    ['an unknown field', { owner: 1 }, 'owner'],
    ['a blank title', { title: '   ' }, 'title'],
    ['a title of 81 characters', { title: 'x'.repeat(81) }, 'title'],
    ['a read-when of 301 characters', { readWhen: `Read when ${'x'.repeat(291)}` }, 'readWhen'],
    [
      'a read-when that does not start with Read when',
      { readWhen: 'Applies when testing' },
      'readWhen',
    ],
    ['a body past the storage bound', { body: 'x'.repeat(60_001) }, 'body'],
    ['a trigger that is not offered', { trigger: 'GLOB' }, 'trigger'],
    ['an expiry that is not a time', { expiresAt: 'tomorrow' }, 'expiresAt'],
    // Postgres has no year 0: without the check this reached the insert and answered a 500
    ['an expiry in year 0000', { expiresAt: '0000-01-01T00:00:00Z' }, 'expiresAt'],
    // Date would roll 2027-02-29 into March: an expiry stored on a day the owner never wrote
    ['an expiry on a day that does not exist', { expiresAt: '2027-02-29T00:00:00Z' }, 'expiresAt'],
  ])('is refused as invalid input: %s', async (_name, extra, field) => {
    const w = await world();
    const res = await h.api(w.user, 'POST', '/api/v1/notes', noteBody(w.viewer, extra));
    expect(res.status).toBe(400);
    expect(res.json.issues.map((issue: Json) => issue.path)).toContain(field);
  });

  test('the limits are inclusive: 80-character title, 300-character read-when, 60,000-character body', async () => {
    const w = await world();
    const created = await createNote(w.user, w.viewer, {
      title: 'x'.repeat(80),
      readWhen: `Read when ${'x'.repeat(290)}`,
      body: 'x'.repeat(60_000),
    });
    expect([created.title.length, created.readWhen.length, created.body.length]).toEqual([
      80, 300, 60_000,
    ]);
  });

  test('a read-when without the prefix is refused with a message naming the prefix', async () => {
    const w = await world();
    const res = await h.api(
      w.user,
      'POST',
      '/api/v1/notes',
      noteBody(w.viewer, { readWhen: 'Applies when testing' }),
    );
    expect(res.json.issues).toEqual([
      { path: 'readWhen', message: expect.stringContaining('Must start with "Read when"') },
    ]);
  });

  test("another user's agent, project and role cannot be named", async () => {
    const w = await world();
    const theirAgent = await h.newAgent(w.other, { name: 'Theirs' });
    const theirRole = await h.newRole(w.other, 'Theirs');
    const theirProject = await h.newProject(w.other, 'Theirs');
    const refused = [
      await createNote(w.user, theirAgent, {}, 400),
      await createNote(w.user, w.viewer, { projectIds: [theirProject] }, 400),
      await createNote(w.user, w.viewer, { share: 'role', roleIds: [theirRole] }, 400),
    ];
    expect(refused.map((body) => body.issues[0].path)).toEqual([
      'agentId',
      'projectIds',
      'roleIds',
    ]);
  });
});

describe('notes of a set of projects over REST', () => {
  test('High tier, data integrity: the set is written, listed under each project, and outlives all but its last project', async () => {
    const w = await world();
    const [lone, spare] = await Promise.all([
      h.newProject(w.user, 'Lone'),
      h.newProject(w.user, 'Spare'),
    ]);
    const idsOf = async (query: string): Promise<Array<number>> =>
      ((await h.api(w.user, 'GET', `/api/v1/notes?${query}`)).json.notes as Array<Json>).map(
        (note) => note.id,
      );
    const global = await createNote(w.user, w.viewer);
    const pair = await createNote(w.user, w.viewer, { projectIds: [w.p2, w.p1, w.p1] });
    const onlyLone = await createNote(w.user, w.viewer, { projectIds: [lone] });
    const withSpare = await createNote(w.user, w.viewer, { projectIds: [w.p1, spare] });
    expect(pair.projectIds).toEqual([w.p1, w.p2].toSorted((first, second) => first - second));
    expect(pair).not.toHaveProperty('projectId');

    const widened = await h.api(w.user, 'PUT', `/api/v1/notes/${global.id}`, {
      title: global.title,
      readWhen: global.readWhen,
      body: global.body,
      trigger: 'RELEVANCE',
      version: 1,
      projectIds: [w.p2],
    });
    expect(widened.status).toBe(200);
    expect(widened.json.projectIds).toEqual([w.p2]);

    const own = `agentId=${w.viewer}`;
    expect(await idsOf(`${own}&projectId=${w.p1}`)).toEqual([withSpare.id, pair.id]);
    expect(await idsOf(`${own}&projectId=${w.p2}`)).toEqual([pair.id, global.id]);
    expect(await idsOf(`${own}&projectId=none`)).not.toContain(global.id);

    expect((await h.api(w.user, 'DELETE', `/api/v1/projects/${spare}`)).status).toBe(204);
    expect((await h.api(w.user, 'GET', `/api/v1/notes/${withSpare.id}`)).json).toMatchObject({
      projectIds: [w.p1],
      archivedAt: null,
    });
    expect((await h.api(w.user, 'DELETE', `/api/v1/projects/${lone}`)).status).toBe(204);
    expect((await h.api(w.user, 'GET', `/api/v1/notes/${onlyLone.id}`)).status).toBe(404);
  });

  test('High tier, untrusted input: another user’s project in a set is refused naming projectIds, on create and on update', async () => {
    const w = await world();
    const theirs = await h.newProject(w.other, 'Theirs');
    const mine = await createNote(w.user, w.viewer, { projectIds: [w.p1] });
    const refusedCreate = await createNote(w.user, w.viewer, { projectIds: [w.p1, theirs] }, 400);
    expect(refusedCreate.issues[0].path).toBe('projectIds');
    const refusedUpdate = await h.api(w.user, 'PUT', `/api/v1/notes/${mine.id}`, {
      title: mine.title,
      readWhen: mine.readWhen,
      body: mine.body,
      trigger: 'RELEVANCE',
      version: 1,
      projectIds: [theirs],
    });
    expect(refusedUpdate.status).toBe(400);
    expect(refusedUpdate.json.issues[0].path).toBe('projectIds');
    expect((await h.api(w.user, 'GET', `/api/v1/notes/${mine.id}`)).json.projectIds).toEqual([
      w.p1,
    ]);
  });
});

describe('paging GET /notes', () => {
  const idsOf = (res: { json: Json }): Array<number> =>
    (res.json.notes as Array<{ id: number }>).map((note) => note.id);

  // Bug caught: a page that repeats or skips a note, loses the cursor, or says there is more when
  // there is not (a last page that still carries nextBefore makes a client loop forever).
  test('first, next and last page, newest first, with the cursor of the next', async () => {
    const w = await world();
    const ids: Array<number> = [];
    for (let made = 0; made < 5; made += 1) ids.push((await createNote(w.user, w.viewer)).id);
    const newestFirst = [...ids].reverse();
    const get = async (query: string): Promise<{ json: Json }> =>
      h.api(w.user, 'GET', `/api/v1/notes?${query}`);
    const first = await get('limit=2');
    expect(idsOf(first)).toEqual(newestFirst.slice(0, 2));
    expect(first.json.nextBefore).toBe(newestFirst[1]);
    const next = await get(`limit=2&before=${first.json.nextBefore}`);
    expect(idsOf(next)).toEqual(newestFirst.slice(2, 4));
    expect(next.json.nextBefore).toBe(newestFirst[3]);
    const last = await get(`limit=2&before=${next.json.nextBefore}`);
    expect(idsOf(last)).toEqual(newestFirst.slice(4));
    expect(last.json.nextBefore).toBeNull();
    // a page exactly the size of what is left has no next page
    expect((await get(`limit=1&before=${newestFirst[3]}`)).json.nextBefore).toBeNull();
    // with no limit the page is the default one, which holds all five
    expect(idsOf(await get(''))).toEqual(newestFirst);
  });

  // Bug caught: a filter applied before the cursor on one page and after it on another, so a page
  // skips matching notes or lists notes the filter excludes.
  test('filters narrow every page, and the cursor pages within them', async () => {
    const w = await world();
    const inProject = { projectIds: [w.p1] };
    const oldest = (await createNote(w.user, w.viewer, inProject)).id as number;
    await createNote(w.user, w.peer);
    const archived = (await createNote(w.user, w.viewer, inProject)).id as number;
    await createNote(w.user, w.peer);
    const newest = (await createNote(w.user, w.viewer, inProject)).id as number;
    await createNote(w.user, w.peer);
    expect((await h.api(w.user, 'POST', `/api/v1/notes/${archived}/archive`)).status).toBe(200);
    const get = async (query: string): Promise<{ json: Json }> =>
      h.api(w.user, 'GET', `/api/v1/notes?${query}`);
    const base = `agentId=${w.viewer}&projectId=${w.p1}`;
    const live = await get(`${base}&limit=1`);
    expect(idsOf(live)).toEqual([newest]);
    const livePage2 = await get(`${base}&limit=1&before=${live.json.nextBefore}`);
    expect(idsOf(livePage2)).toEqual([oldest]);
    expect(livePage2.json.nextBefore).toBeNull();
    const gone = await get(`${base}&state=archived&limit=1`);
    expect(idsOf(gone)).toEqual([archived]);
    expect(gone.json.nextBefore).toBeNull();
    expect(idsOf(await get(`${base}&state=all`))).toEqual([newest, archived, oldest]);
    expect(idsOf(await get(`agentId=${w.peer}&projectId=none&limit=2`))).toHaveLength(2);
  });

  // Bug caught (High tier, untrusted input): a limit or cursor that is not a whole number in range
  // reaching the query, or another user's notes listed through a cursor.
  test("refuses a bad limit or cursor naming the field, and lists only the caller's notes", async () => {
    const w = await world();
    await createNote(w.user, w.viewer);
    for (const query of ['limit=0', 'limit=201', 'limit=x', 'before=0', 'before=x']) {
      const res = await h.api(w.user, 'GET', `/api/v1/notes?${query}`);
      expect({ query, status: res.status }).toEqual({ query, status: 400 });
    }
    expect(idsOf(await h.api(w.other, 'GET', '/api/v1/notes?before=999999999'))).toEqual([]);
  });
});

describe('audit fields over REST', () => {
  const rowOf = async (id: number): Promise<Json> => {
    const { default: Note } = await import('../database/models/Note');
    return (await Note.findByPk(id))?.get({ plain: true });
  };

  // High tier (data integrity). Bugs caught: an owner write that records no editor or the agent as
  // editor, an owner archive that invents a reason, a restore that keeps the old archive record, and
  // a note the hub's expiry archived that reads as unarchived-by-anyone.
  test('the owner is recorded as editor and archiver, a restore clears the archive, expiry is the hub', async () => {
    const w = await world();
    const made = await createNote(w.user, w.viewer, { expiresAt: future() });
    expect(made).toMatchObject({
      lastEditedByKind: 'owner',
      lastEditedByAgentId: null,
      archivedByKind: null,
      archivedByAgentId: null,
      archiveReason: null,
    });
    const edit = {
      version: made.version,
      title: 'Edited',
      readWhen: 'Read when editing',
      body: 'x',
      trigger: 'RELEVANCE',
    };
    expect((await h.api(w.user, 'PUT', `/api/v1/notes/${made.id}`, edit)).json).toMatchObject({
      lastEditedByKind: 'owner',
    });
    const archived = (await h.api(w.user, 'POST', `/api/v1/notes/${made.id}/archive`)).json;
    expect(archived).toMatchObject({
      archivedByKind: 'owner',
      archivedByAgentId: null,
      archiveReason: null,
    });
    expect((await h.api(w.user, 'POST', `/api/v1/notes/${made.id}/restore`)).json).toMatchObject({
      archivedAt: null,
      archivedByKind: null,
      archiveReason: null,
      lastEditedByKind: 'owner',
    });

    // an agent's edit is recorded as the agent's, then the hub's expiry pass archives the note
    const { Note } = { Note: (await import('../database/models/Note')).default };
    await Note.update(
      {
        lastEditedByKind: 'agent',
        lastEditedByAgentId: w.viewer,
        expiresAt: new Date(Date.now() - 1000),
      },
      { where: { id: made.id }, silent: true },
    );
    const { archiveExpiredNotes } = await import('../modules/notes/expiry');
    await archiveExpiredNotes();
    expect(await rowOf(made.id)).toMatchObject({
      archivedByKind: 'hub',
      archivedByAgentId: null,
      archiveReason: 'Its expiry date passed',
      lastEditedByKind: 'agent',
      lastEditedByAgentId: w.viewer,
    });
  });

  // Bug caught: the database accepting an archive record on a live note or a reason over 500
  // characters, which the module would then have to catch alone.
  test('the database refuses an archive record on a live note and a reason past 500 characters', async () => {
    const w = await world();
    const made = await createNote(w.user, w.viewer);
    const { default: Note } = await import('../database/models/Note');
    await expect(
      Note.update({ archiveReason: 'why' }, { where: { id: made.id }, silent: true }),
    ).rejects.toThrow();
    await expect(
      Note.update(
        { archivedAt: new Date(), archivedByKind: 'owner', archiveReason: 'x'.repeat(501) },
        { where: { id: made.id }, silent: true },
      ),
    ).rejects.toThrow();
  });
});

describe('token counts', () => {
  // Bug caught (High tier, data integrity): a count that is not filled after a save, one that
  // stays after the text it measured changed, or an edit of the body wiping the header's count.
  test("the count worker fills a note's counts, an edit nulls only the counts of the text it changed", async () => {
    const w = await world();
    const note = await createNote(w.user, w.viewer, {
      title: 'Counted',
      body: 'Four words in body.',
    });
    expect([note.headerTokens, note.contentTokens]).toEqual([null, null]);

    await measureNotes();
    const read = async (): Promise<Json> =>
      (await h.api(w.user, 'GET', `/api/v1/notes/${note.id}`)).json;
    const measured = await read();
    expect(measured.headerTokens).toBe('- **Counted**: Read when testing'.length);
    expect(measured.contentTokens).toBe('### Counted\n\nFour words in body.'.length);

    const put = (extra: object): Promise<Awaited<ReturnType<Harness['api']>>> =>
      h.api(w.user, 'PUT', `/api/v1/notes/${note.id}`, {
        title: 'Counted',
        readWhen: 'Read when testing',
        body: 'Four words in body.',
        trigger: 'RELEVANCE',
        version: measured.version,
        ...extra,
      });
    const bodyEdit = await put({ body: 'A new body.' });
    expect([bodyEdit.json.headerTokens, bodyEdit.json.contentTokens]).toEqual([
      measured.headerTokens,
      null,
    ]);
    await measureNotes();
    const titleEdit = await put({
      title: 'Renamed',
      body: 'A new body.',
      version: bodyEdit.json.version,
    });
    expect([titleEdit.json.headerTokens, titleEdit.json.contentTokens]).toEqual([null, null]);
    await measureNotes();
    expect(await read()).toMatchObject({
      headerTokens: '- **Renamed**: Read when testing'.length,
      contentTokens: '### Renamed\n\nA new body.'.length,
    });
  });
});
