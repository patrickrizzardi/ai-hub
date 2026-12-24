import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { SessionPullsSchema } from '../../shared/validation/SessionPulls';
import { storePull } from '../modules/githubPulls';
import { listedPullOf } from '../modules/pullList/githubPulls';
import { recordSessionPull } from '../modules/sessionPulls/store';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { startHarness } from './harness';
import type { Harness } from './harness';

const SLUG = 'octo/shop';
const SHA = (digit: string): string => digit.repeat(40);

let h: Harness;
let api: FakeGithub;
const world = {
  user: 0,
  stranger: 0,
  project: 0,
  leader: '',
  dispatched: '',
  predecessor: '',
  unrelated: '',
};

const newSession = async (
  accountId: number,
  agentId: number | null,
  parentSessionId: string | null,
): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({
    id,
    accountId,
    userId: world.user,
    agentId,
    parentSessionId,
    projectId: world.project,
  });
  return id;
};

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url });
  world.user = await h.newUser();
  world.stranger = await h.newUser();
  await h.newGitToken(world.user);
  const made = await h.newHubProject(world.user, 'Shop');
  world.project = made.id;
  const { default: Project } = await import('../database/models/Project');
  await Project.update({ githubUrl: `https://github.com/${SLUG}` }, { where: { id: made.id } });
  const account = await h.newAccount(world.user);
  const [leaderAgent, builderAgent] = await Promise.all([
    h.newAgent(world.user, { name: 'Director' }),
    h.newAgent(world.user, { name: 'Backend Engineer' }),
  ]);
  world.leader = await newSession(account, leaderAgent, null);
  world.dispatched = await newSession(account, builderAgent, world.leader);
  world.predecessor = await newSession(account, leaderAgent, null);
  world.unrelated = await newSession(account, builderAgent, null);
  const { default: Session } = await import('../database/models/Session');
  await Session.update({ replacedBySessionId: world.leader }, { where: { id: world.predecessor } });
});

beforeEach(async () => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(`DELETE FROM "githubPulls" WHERE "projectId" = $1`, {
    bind: [world.project],
  });
});

afterAll(async () => {
  await h.stop();
  await api.stop();
});

const opened = async (sessionId: string, prNumber: number): Promise<void> =>
  recordSessionPull({ userId: world.user, projectId: world.project, prNumber, sessionId });

const githubPull = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  state: 'open',
  title: `Pull request ${number}`,
  draft: false,
  body: null,
  html_url: `https://github.com/${SLUG}/pull/${number}`,
  updated_at: `2026-12-09T10:0${number}:00Z`,
  merged_at: null,
  closed_at: null,
  head: { sha: SHA('a'), ref: `feature-${number}`, repo: { full_name: SLUG } },
  ...extra,
});

const storeFromGithub = async (...answers: Array<ReturnType<typeof githubPull>>): Promise<void> => {
  for (const answer of answers) {
    await storePull(world.user, world.project, listedPullOf(answer));
  }
};

const readPulls = async (sessionId: string, userId = world.user) =>
  h.api(userId, 'GET', `/api/v1/sessions/${sessionId}/pulls`);

describe('the pull requests a session tree opened', () => {
  test('High: a closed-unmerged or unrelated pull listed, a merged one the session opened dropped, or a dispatched or hand-off pull missed, or a GitHub read per row: lists the open, draft and merged pulls of the tree from the database', async () => {
    await opened(world.leader, 1);
    await opened(world.dispatched, 2);
    await opened(world.predecessor, 3);
    await opened(world.dispatched, 4);
    await opened(world.unrelated, 5);
    await opened(world.leader, 6);
    await opened(world.leader, 7);
    await opened(world.leader, 8);
    await storeFromGithub(
      githubPull(1),
      githubPull(2, { draft: true }),
      githubPull(3),
      githubPull(5),
      githubPull(7, {
        state: 'closed',
        merged_at: '2026-12-09T10:07:30Z',
        closed_at: '2026-12-09T10:07:30Z',
      }),
      githubPull(8, { state: 'closed', closed_at: '2026-12-09T10:08:30Z' }),
    );
    const { saveVerdict } = await import('../modules/doorVerdict/store');
    await saveVerdict({
      userId: world.user,
      projectId: world.project,
      prNumber: 2,
      headSha: SHA('a'),
      verdict: 'wouldAutoMerge',
      reasons: [],
      inputs: {
        prTitle: null,
        prState: 'open',
        baseRef: 'main',
        changedFileCount: 0,
        changedFiles: [],
        labels: [],
        ci: null,
        touchedEntries: [
          { id: 'checkout', title: 'Checkout', fileCount: 2, drivenBy: ['drive-1'] },
          { id: 'cart', title: 'Cart', fileCount: 1, drivenBy: [] },
        ],
        featureMap: { state: 'ok', entryIds: ['checkout', 'cart'] },
        drives: [],
      },
    });
    const { sequelize } = await import('../database/models');
    await sequelize.query(
      `INSERT INTO "browserDrives" ("userId", "sessionId", "projectId", "prNumber", "prHeadSha", "status", "endedAt", "kind")
       VALUES ($1, $2, $3, 2, $4, 'finished', now(), 'script')`,
      { bind: [world.user, world.dispatched, world.project, SHA('a')] },
    );
    const requestsBefore = api.requests.length;

    const answer = await readPulls(world.leader);

    expect(answer.status).toBe(200);
    expect(api.requests.slice(requestsBefore)).toEqual([]);
    const view = v.parse(SessionPullsSchema, answer.json);
    expect(view.pulls.map((row) => [row.number, row.draft, row.openedByAgent, row.state])).toEqual([
      [7, false, 'Director', 'merged'],
      [3, false, 'Director', 'open'],
      [2, true, 'Backend Engineer', 'open'],
      [1, false, 'Director', 'open'],
    ]);
    expect(view.pulls.find((row) => row.number === 2)).toMatchObject({
      projectId: world.project,
      projectName: 'Shop',
      openedBySessionId: world.dispatched,
      driveCount: 1,
      verdict: { kind: 'wouldAutoMerge', onOlderHead: false },
      proof: { driven: 1, total: 2 },
      openedBy: 'Backend Engineer',
      holdReason: null,
      ci: { failedChecks: [] },
    });
    expect(view.pulls.find((row) => row.number === 1)).toMatchObject({
      proof: null,
      openedBy: 'Director',
    });
    expect(view.projects).toEqual([
      {
        projectId: world.project,
        name: 'Shop',
        slug: SLUG,
        state: 'ok',
        error: null,
        syncedAt: null,
        syncFailing: false,
      },
    ]);
    const fromChild = v.parse(SessionPullsSchema, (await readPulls(world.dispatched)).json);
    expect(fromChild.pulls.map((row) => row.number)).toEqual([2]);
  });

  test('High: a first opener replaced by a later session, or a pull opened a second time: keeps the first opener', async () => {
    await opened(world.unrelated, 1);
    await storeFromGithub(githubPull(1));

    const view = v.parse(SessionPullsSchema, (await readPulls(world.leader)).json);

    expect(view.pulls.map((row) => [row.number, row.openedBySessionId])).toEqual([
      [1, world.leader],
    ]);
  });

  test("High: another user reading a session's pulls: 404, the same as a missing session", async () => {
    await storeFromGithub(githubPull(1));
    expect((await readPulls(world.leader, world.stranger)).status).toBe(404);
    expect((await readPulls(crypto.randomUUID())).status).toBe(404);
    expect((await readPulls(world.leader)).status).toBe(200);
  });
});
