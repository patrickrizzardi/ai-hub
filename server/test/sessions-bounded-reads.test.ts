import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SessionView } from '../../shared/validation/Session';
import { isProjectLead } from '../../shared/utils/sessionList';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * GET /api/v1/sessions with ids, ancestors, limit, roots, projectLeads and running
 * (shared/validation/Session.ts SessionsQuerySchema), through the real HTTP layer and a real
 * database, each compared with the rows of an ids read of the same sessions. Run with the compose
 * stack up: see harness.ts.
 */

let h: Harness;
let Session: typeof import('../database/models/Session').default;
let Run: typeof import('../database/models/Run').default;

beforeAll(async () => {
  h = await startHarness();
  ({ default: Session } = await import('../database/models/Session'));
  ({ default: Run } = await import('../database/models/Run'));
});

afterAll(async () => {
  await h.stop();
});

const MINUTE = 60_000;

interface World {
  user: number;
  accountId: number;
  projectOne: number;
  projectTwo: number;
}

const newWorld = async (): Promise<World> => {
  const user = await h.newUser();
  const accountId = await h.newAccount(user);
  return {
    user,
    accountId,
    projectOne: await h.newProject(user, 'One'),
    projectTwo: await h.newProject(user, 'Two'),
  };
};

interface Seed {
  parent?: string;
  projectId?: number;
  noProject?: boolean;
  updatedMinutesAgo?: number;
}

const seedSession = async (world: World, seed: Seed = {}): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({
    id,
    accountId: world.accountId,
    userId: world.user,
    parentSessionId: seed.parent ?? null,
    projectId: seed.projectId ?? null,
    noProject: seed.noProject ?? false,
    originalBrief: seed.parent === undefined ? null : 'brief',
  });
  if (seed.updatedMinutesAgo !== undefined) {
    await Session.update(
      { updatedAt: new Date(Date.now() - seed.updatedMinutesAgo * MINUTE) },
      { where: { id }, silent: true },
    );
  }
  return id;
};

const seedRun = async (
  world: World,
  sessionId: string,
  { endedMinutesAgo }: { endedMinutesAgo: number | null },
): Promise<void> => {
  const now = Date.now();
  await Run.create({
    runId: crypto.randomUUID(),
    sessionId,
    userId: world.user,
    startedAt: new Date(now - ((endedMinutesAgo ?? 0) + 1) * MINUTE),
    endedAt: endedMinutesAgo === null ? null : new Date(now - endedMinutesAgo * MINUTE),
    ...(endedMinutesAgo === null ? {} : { outcome: 'finished' as const, reply: '' }),
  });
};

const read = async (world: World, query: string): Promise<Array<SessionView>> => {
  const response = await h.api(world.user, 'GET', `/api/v1/sessions${query}`);
  expect(response.status).toBe(200);
  return response.json as Array<SessionView>;
};

const idsOf = (views: Array<SessionView>): Array<string> => views.map((view) => view.id);

const viewsByIdOf = async (world: World, ids: Array<string>): Promise<Map<string, SessionView>> =>
  new Map((await read(world, `?ids=${ids.join(',')}`)).map((view) => [view.id, view]));

describe('bounded session reads', () => {
  // Medium tier (an endpoint, with the authorization negative). Bug caught: the whole list served again for a
  // request with no mode; ids that answers rows that differ from the view's, lets another user's session through, takes an unbounded id
  // count, or an ancestors read that stops short of the top; limit that ignores topLevel's order.
  test('ids, ancestors and limit answer the same rows as an ids read, bounded, and a read with no mode is refused', async () => {
    const world = await newWorld();
    const stranger = await newWorld();
    const top = await seedSession(world, { updatedMinutesAgo: 30 });
    const middle = await seedSession(world, {
      parent: top,
      projectId: world.projectOne,
      updatedMinutesAgo: 20,
    });
    const bottom = await seedSession(world, {
      parent: middle,
      projectId: world.projectOne,
      updatedMinutesAgo: 10,
    });
    const other = await seedSession(world, { updatedMinutesAgo: 5 });
    const foreign = await seedSession(stranger);
    const everyView = await viewsByIdOf(world, [top, middle, bottom, other]);
    const rowsOf = (...ids: Array<string>): Array<SessionView> =>
      ids.map((id) => everyView.get(id) as SessionView);

    expect(await read(world, `?ids=${bottom},${other}`)).toEqual(rowsOf(other, bottom));
    expect(idsOf(await read(world, `?ids=${bottom},${foreign},not-a-uuid`))).toEqual([bottom]);
    expect(idsOf(await read(world, `?ids=${bottom}&ancestors=true`))).toEqual([
      bottom,
      middle,
      top,
    ]);
    expect(await read(world, '?ids=')).toEqual([]);
    expect(idsOf(await read(world, '?limit=2'))).toEqual([other, bottom]);
    expect(idsOf(await read(world, '?topLevel=true&limit=1'))).toEqual([other]);

    const tooMany = Array.from({ length: 101 }, () => crypto.randomUUID()).join(',');
    const refusals = [
      '',
      '?topLevel=false',
      '?topLevel=true&roots=true',
      '?projectLeads=0',
      `?projectLeads=${world.projectOne}&limit=5`,
      `?ids=${tooMany}`,
      `?ids=${bottom}&running=true`,
      `?ids=${bottom}&limit=5`,
      '?ancestors=true',
      '?sinceMinutes=10',
      '?running=true&topLevel=true',
      '?limit=0',
      '?limit=201',
    ];
    for (const query of refusals) {
      expect((await h.api(world.user, 'GET', `/api/v1/sessions${query}`)).status).toBe(400);
    }
  });

  // High tier (data integrity: the Running view draws from exactly these rows). Bug caught: a
  // running window that leaves out an ancestor (the chief or the lead above a working session), a
  // tree member the view would draw, or one no-project child that makes a no-project session a
  // chief; or that brings in a finished tree, a session of another project below a lead (it heads
  // its own tree), or another user's rows.
  test('running answers the active sessions with their ancestors, project trees and chief marker, and nothing finished', async () => {
    const world = await newWorld();
    const chief = await seedSession(world, { noProject: true, updatedMinutesAgo: 600 });
    const lead = await seedSession(world, {
      parent: chief,
      projectId: world.projectOne,
      updatedMinutesAgo: 600,
    });
    const working = await seedSession(world, {
      parent: lead,
      projectId: world.projectOne,
      updatedMinutesAgo: 600,
    });
    const finishedSibling = await seedSession(world, {
      parent: lead,
      projectId: world.projectOne,
      updatedMinutesAgo: 600,
    });
    const noProjectHelper = await seedSession(world, {
      parent: lead,
      noProject: true,
      updatedMinutesAgo: 600,
    });
    const otherProjectLead = await seedSession(world, {
      parent: lead,
      projectId: world.projectTwo,
      updatedMinutesAgo: 600,
    });
    const otherProjectChild = await seedSession(world, {
      parent: otherProjectLead,
      projectId: world.projectTwo,
      updatedMinutesAgo: 600,
    });
    const chiefKids = [
      await seedSession(world, { parent: chief, noProject: true, updatedMinutesAgo: 600 }),
      await seedSession(world, { parent: chief, noProject: true, updatedMinutesAgo: 600 }),
    ];
    const recentlyRan = await seedSession(world, {
      projectId: world.projectTwo,
      updatedMinutesAgo: 600,
    });
    const recentlyRanChild = await seedSession(world, {
      parent: recentlyRan,
      projectId: world.projectTwo,
      updatedMinutesAgo: 600,
    });
    const longFinished = await seedSession(world, {
      projectId: world.projectOne,
      updatedMinutesAgo: 600,
    });
    const longFinishedChild = await seedSession(world, {
      parent: longFinished,
      projectId: world.projectOne,
      updatedMinutesAgo: 600,
    });
    const strangerWorld = await newWorld();
    const strangerRunning = await seedSession(strangerWorld, {
      projectId: strangerWorld.projectOne,
    });
    await seedRun(strangerWorld, strangerRunning, { endedMinutesAgo: null });
    await seedRun(world, working, { endedMinutesAgo: null });
    await seedRun(world, recentlyRan, { endedMinutesAgo: 10 });
    await seedRun(world, longFinished, { endedMinutesAgo: 120 });
    await seedRun(world, finishedSibling, { endedMinutesAgo: 600 });

    const everyView = await viewsByIdOf(world, [
      chief,
      lead,
      working,
      finishedSibling,
      noProjectHelper,
      otherProjectLead,
      otherProjectChild,
      ...chiefKids,
      recentlyRan,
      recentlyRanChild,
      longFinished,
      longFinishedChild,
    ]);
    const running = await read(world, '?running=true');

    const inTheView = [
      chief,
      lead,
      working,
      finishedSibling,
      noProjectHelper,
      recentlyRan,
      recentlyRanChild,
    ];
    const chiefMarker = running.filter((view) => chiefKids.includes(view.id));
    expect(
      idsOf(running)
        .filter((id) => !chiefKids.includes(id))
        .toSorted(),
    ).toEqual(inTheView.toSorted());
    expect(chiefMarker).toHaveLength(1);
    expect(idsOf(running)).not.toContain(otherProjectLead);
    expect(idsOf(running)).not.toContain(otherProjectChild);
    for (const view of running) expect(view).toEqual(everyView.get(view.id) as SessionView);

    const longer = idsOf(await read(world, '?running=true&sinceMinutes=180'));
    expect(longer).toContain(longFinished);
    expect(longer).toContain(longFinishedChild);
    expect(idsOf(running)).not.toContain(longFinished);
  });

  // High tier (data integrity). Bug caught: a running window with no bound, which rebuilds the
  // unbounded list when a lead's tree grows; or one that answers a 400 past it, which breaks the
  // Running view when the most is happening; or one that cuts the running session and its lead
  // before the newest idle children.
  test('running past 3,000 sessions answers 3,000, the running one and its lead first, with the truncated header', async () => {
    const world = await newWorld();
    const lead = await seedSession(world, { projectId: world.projectOne, updatedMinutesAgo: 600 });
    const working = await seedSession(world, {
      parent: lead,
      projectId: world.projectOne,
      updatedMinutesAgo: 600,
    });
    await seedRun(world, working, { endedMinutesAgo: null });
    await Session.bulkCreate(
      Array.from({ length: 3_000 }, () => ({
        id: crypto.randomUUID(),
        accountId: world.accountId,
        userId: world.user,
        parentSessionId: lead,
        projectId: world.projectOne,
        originalBrief: 'brief',
      })),
    );

    const response = await fetch(`${h.baseUrl}/api/v1/sessions?running=true`, {
      headers: { 'x-test-user': String(world.user) },
    });
    const views = (await response.json()) as Array<SessionView>;
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Sessions-Truncated')).toBe('true');
    expect(views).toHaveLength(3_000);
    expect(idsOf(views)).toContain(working);
    expect(idsOf(views)).toContain(lead);
  });

  test('High: the project tab loses a lead or lists a session below one: projectLeads is the lead rule over every session', async () => {
    const world = await newWorld();
    const stranger = await newWorld();
    const chief = await seedSession(world, { noProject: true });
    const lead = await seedSession(world, { parent: chief, projectId: world.projectOne });
    const child = await seedSession(world, { parent: lead, projectId: world.projectOne });
    const crossing = await seedSession(world, { parent: child, projectId: world.projectTwo });
    const returning = await seedSession(world, { parent: crossing, projectId: world.projectOne });
    const secondLead = await seedSession(world, { projectId: world.projectOne });
    const retiredLead = await seedSession(world, { projectId: world.projectOne });
    await Session.update({ retired: true }, { where: { id: retiredLead } });
    const otherProject = await seedSession(world, { projectId: world.projectTwo });
    const foreign = await seedSession(stranger, { projectId: stranger.projectOne });
    const views = await viewsByIdOf(world, [
      chief,
      lead,
      child,
      crossing,
      returning,
      secondLead,
      retiredLead,
      otherProject,
      foreign,
    ]);
    const expected = [...views.values()].filter((view) =>
      isProjectLead(view, world.projectOne, (id) => views.get(id)),
    );

    const leads = await read(world, `?projectLeads=${world.projectOne}`);

    expect(idsOf(leads).toSorted()).toEqual(idsOf(expected).toSorted());
    expect(idsOf(leads).toSorted()).toEqual([lead, retiredLead, secondLead].toSorted());
    expect(leads).toEqual(leads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    for (const view of leads) expect(view).toEqual(views.get(view.id) as SessionView);
    expect(await read(stranger, `?projectLeads=${world.projectOne}`)).toEqual([]);
  });

  test('Medium: a picker list drops a verifier or an observer session it showed: roots is the parentless and handed-over sessions, newest first', async () => {
    const world = await newWorld();
    const top = await seedSession(world, { updatedMinutesAgo: 30 });
    const child = await seedSession(world, { parent: top, updatedMinutesAgo: 20 });
    const handedOver = await seedSession(world, { parent: child, updatedMinutesAgo: 10 });
    await Session.update({ handedOver: true }, { where: { id: handedOver } });
    const observer = await seedSession(world, { updatedMinutesAgo: 5 });
    await Session.update({ mode: 'observe' }, { where: { id: observer } });
    const views = await viewsByIdOf(world, [top, child, handedOver, observer]);
    const expected = [...views.values()]
      .filter((view) => view.parentSessionId === null || view.handedTo !== null)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    expect(await read(world, '?roots=true')).toEqual(expected);
    expect(idsOf(expected)).toEqual([observer, handedOver, top]);
    expect(idsOf(await read(world, '?roots=true&limit=2'))).toEqual([observer, handedOver]);
  });
});
