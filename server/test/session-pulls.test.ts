import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { SessionPullsSchema } from '../../shared/validation/SessionPulls';
import { recordSessionPull } from '../modules/sessionPulls/store';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { GITHUB_API_ORIGIN } from './routeGithubOrigins';

const SLUG = 'octo/shop';
const OPEN_PATH = `/repos/${SLUG}/pulls?state=open&sort=updated&direction=desc&per_page=100`;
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

const readPulls = async (sessionId: string, userId = world.user) =>
  h.api(userId, 'GET', `/api/v1/sessions/${sessionId}/pulls`);

describe('the pull requests a session tree opened', () => {
  test('High: a merged or unrelated pull listed, or a dispatched or hand-off pull missed, or one GitHub read per row: lists the open and draft pulls of the tree, one list call', async () => {
    await opened(world.leader, 1);
    await opened(world.dispatched, 2);
    await opened(world.predecessor, 3);
    await opened(world.dispatched, 4);
    await opened(world.unrelated, 5);
    await opened(world.leader, 6);
    api.route('GET', OPEN_PATH, {
      body: [githubPull(1), githubPull(2, { draft: true }), githubPull(3), githubPull(5)],
    });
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
        touchedEntries: [],
        featureMap: { state: 'missing', entryIds: [] },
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
    expect(api.requests.slice(requestsBefore).map(({ path }) => path)).toEqual([OPEN_PATH]);
    const view = v.parse(SessionPullsSchema, answer.json);
    expect(view.pulls.map((row) => [row.number, row.draft, row.openedByAgent, row.state])).toEqual([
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
    });
    expect(view.projects).toEqual([
      {
        projectId: world.project,
        name: 'Shop',
        slug: SLUG,
        state: 'ok',
        error: null,
      },
    ]);
    const fromChild = v.parse(SessionPullsSchema, (await readPulls(world.dispatched)).json);
    expect(fromChild.pulls.map((row) => row.number)).toEqual([2]);
  });

  test('High: a first opener replaced by a later session, or a pull opened a second time: keeps the first opener', async () => {
    await opened(world.unrelated, 1);
    api.route('GET', OPEN_PATH, { body: [githubPull(1)] });

    const view = v.parse(SessionPullsSchema, (await readPulls(world.leader)).json);

    expect(view.pulls.map((row) => [row.number, row.openedBySessionId])).toEqual([
      [1, world.leader],
    ]);
  });

  test('Medium: an open list longer than the hub reads shown as whole: reports the project failed, never a partial list', async () => {
    const lastPage = 21;
    const page = (number: number) => ({
      body: [githubPull(number)],
      headers: {
        link: `<${GITHUB_API_ORIGIN}/repos/${SLUG}/pulls?page=${number + 1}>; rel="next"`,
      },
    });
    api.route('GET', OPEN_PATH, page(1));
    for (let number = 2; number <= lastPage; number += 1) {
      api.route('GET', `/repos/${SLUG}/pulls?page=${number}`, page(number));
    }

    const view = v.parse(SessionPullsSchema, (await readPulls(world.leader)).json);

    expect(view.pulls).toEqual([]);
    expect(view.projects[0]).toMatchObject({ state: 'failed' });
    expect(view.projects[0]?.error).toContain('more open pull requests');
  });

  test("Medium: GitHub's failure blanking the menu: answers 200 with the project failed and GitHub's words", async () => {
    api.route('GET', OPEN_PATH, { status: 502, body: { message: 'Bad Gateway' } });

    const answer = await readPulls(world.leader);

    expect(answer.status).toBe(200);
    expect(v.parse(SessionPullsSchema, answer.json)).toMatchObject({
      pulls: [],
      projects: [
        {
          projectId: world.project,
          name: 'Shop',
          state: 'failed',
          error: 'GitHub refused it (HTTP 502): Bad Gateway.',
        },
      ],
    });
  });

  test("High: another user reading a session's pulls: 404, the same as a missing session", async () => {
    api.route('GET', OPEN_PATH, { body: [githubPull(1)] });
    expect((await readPulls(world.leader, world.stranger)).status).toBe(404);
    expect((await readPulls(crypto.randomUUID())).status).toBe(404);
    expect((await readPulls(world.leader)).status).toBe(200);
  });
});
