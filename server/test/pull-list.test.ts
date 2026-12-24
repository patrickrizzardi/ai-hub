import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../database/models';
import { saveVerdict } from '../modules/doorVerdict/store';
import { markProjectSyncFailed, syncOpenPulls } from '../modules/githubPulls';
import { setPullHold } from '../modules/githubPulls/holds';
import { snapshotOf } from '../modules/sessions';
import { gitTokenOf } from '../modules/worktrees/project';
import { rulesSyncBody } from '../modules/rulesSync/syncPullRequest';
import { ProjectPullsSchema } from '../../shared/validation/PullList';
import type { ProjectPulls } from '../../shared/validation/PullList';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { GITHUB_API_ORIGIN } from './routeGithubOrigins';

const SLUG = 'octo/shop';
const OPEN_PATH = `/repos/${SLUG}/pulls?state=open&sort=updated&direction=desc&per_page=100`;
const CLOSED_PATH = `/repos/${SLUG}/pulls?state=closed&sort=updated&direction=desc&per_page=100`;
const SHA = (digit: string): string => digit.repeat(40);

let h: Harness;
let api: FakeGithub;
const world = { user: 0, stranger: 0, project: 0, session: '' };

const newGithubProject = async (name: string, slug: string | null): Promise<number> => {
  const made = await h.newHubProject(world.user, name);
  const { default: Project } = await import('../database/models/Project');
  if (slug !== null) {
    await Project.update({ githubUrl: `https://github.com/${slug}` }, { where: { id: made.id } });
  }
  return made.id;
};

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url });
  world.user = await h.newUser();
  world.stranger = await h.newUser();
  await h.newGitToken(world.user);
  world.project = await newGithubProject('Shop', SLUG);
  const account = await h.newAccount(world.user);
  const { default: Session } = await import('../database/models/Session');
  world.session = crypto.randomUUID();
  await Session.create({
    id: world.session,
    accountId: account,
    userId: world.user,
    agentId: null,
    projectId: world.project,
  });
});

beforeEach(async () => {
  await sequelize.query(`DELETE FROM "githubPulls" WHERE "projectId" = $1`, {
    bind: [world.project],
  });
  await sequelize.query(`DELETE FROM "githubPullSyncs" WHERE "projectId" = $1`, {
    bind: [world.project],
  });
  await sequelize.query(`DELETE FROM "githubPullSyncFailures" WHERE "projectId" = $1`, {
    bind: [world.project],
  });
  for (const digit of '0123456789abcdef') {
    const sha = SHA(digit);
    api.route('GET', `/repos/${SLUG}/commits/${sha}/check-runs`, { body: { check_runs: [] } });
    api.route('GET', `/repos/${SLUG}/commits/${sha}/status`, { body: { statuses: [] } });
  }
  api.route('GET', `/repos/${SLUG}/actions/runs`, { body: { workflow_runs: [] } });
});

const fillFromGithub = async (): Promise<void> => {
  await syncOpenPulls({
    userId: world.user,
    projectId: world.project,
    slug: SLUG,
    token: await gitTokenOf(world.user),
    readCiSnapshot: async (headSha) => snapshotOf(await gitTokenOf(world.user), SLUG, headSha),
  });
};

afterAll(async () => {
  await h.stop();
  await api.stop();
});

interface ListedPull {
  number: number;
  state?: 'open' | 'closed';
  title?: string;
  draft?: boolean;
  sha?: string;
  ref?: string;
  headRepo?: string | null;
  body?: string | null;
  updated?: string;
  merged?: string | null;
  closed?: string | null;
}

const pullAnswer = (pull: ListedPull) => ({
  number: pull.number,
  state: pull.state ?? 'open',
  title: pull.title ?? `Pull request ${pull.number}`,
  draft: pull.draft ?? false,
  body: pull.body ?? null,
  html_url: `https://github.com/${SLUG}/pull/${pull.number}`,
  updated_at: pull.updated ?? '2026-12-09T10:00:00Z',
  merged_at: pull.merged ?? null,
  closed_at: pull.closed ?? null,
  head: {
    sha: pull.sha ?? SHA('a'),
    ref: pull.ref ?? `feature-${pull.number}`,
    repo: pull.headRepo === null ? null : { full_name: pull.headRepo ?? SLUG },
  },
});

const routeList = (pulls: Array<ListedPull>): void => {
  api.route('GET', OPEN_PATH, {
    body: pulls.filter((pull) => (pull.state ?? 'open') === 'open').map(pullAnswer),
  });
  api.route('GET', CLOSED_PATH, {
    body: pulls.filter((pull) => pull.state === 'closed').map(pullAnswer),
  });
};

const readPulls = async (projectId = world.project, userId = world.user) =>
  h.api(userId, 'GET', `/api/v1/projects/${projectId}/pulls`);

const rowOf = (json: ProjectPulls, number: number) =>
  json.pulls.find((row) => row.number === number);

const storeVerdict = async (number: number, sha: string, verdict: 'needsChief' | 'noProof') =>
  saveVerdict({
    userId: world.user,
    projectId: world.project,
    prNumber: number,
    headSha: sha,
    verdict,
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

const insertDrive = async (number: number | null, sha: string, status: string): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "browserDrives" ("userId", "sessionId", "projectId", "prNumber", "prHeadSha", "status", "endedAt", "kind")
     VALUES ($1, $2, $3, $4, $5, $6, ${status === 'open' ? 'NULL' : 'now()'}, 'script')`,
    {
      type: QueryTypes.INSERT,
      bind: [world.user, world.session, world.project, number, sha, status],
    },
  );
};

describe('the pull request list of a project', () => {
  test('Medium: merged read as closed, or a verdict or drive count of another head or pull, or a GitHub read on read: lists every state from the database with the stored verdict and finished drives', async () => {
    routeList([
      { number: 1, sha: SHA('1'), updated: '2026-12-09T12:00:00Z' },
      { number: 2, draft: true, sha: SHA('2') },
      {
        number: 3,
        state: 'closed',
        sha: SHA('3'),
        merged: '2026-12-08T09:00:00Z',
        closed: '2026-12-08T09:00:00Z',
      },
      { number: 4, state: 'closed', sha: SHA('4'), closed: '2026-12-07T09:00:00Z' },
      { number: 5, sha: SHA('5') },
    ]);
    await storeVerdict(1, SHA('1'), 'needsChief');
    await storeVerdict(3, SHA('3'), 'noProof');
    await storeVerdict(5, SHA('b'), 'noProof');
    await storeVerdict(5, SHA('c'), 'needsChief');
    await storeVerdict(99, SHA('1'), 'needsChief');
    await insertDrive(1, SHA('1'), 'finished');
    await insertDrive(1, SHA('0'), 'finished');
    await insertDrive(1, SHA('1'), 'abandoned');
    await insertDrive(1, SHA('1'), 'failed');
    await insertDrive(1, SHA('1'), 'open');
    await insertDrive(4, SHA('4'), 'finished');
    await insertDrive(null, SHA('2'), 'finished');
    await insertDrive(null, SHA('9'), 'finished');
    await fillFromGithub();
    const requestsBefore = api.requests.length;

    const answer = await readPulls();

    expect(answer.status).toBe(200);
    expect(api.requests.slice(requestsBefore)).toEqual([]);
    const view = v.parse(ProjectPullsSchema, answer.json);
    expect(view).toMatchObject({
      projectId: world.project,
      name: 'Shop',
      slug: SLUG,
      state: 'ok',
      error: null,
      closedTruncated: false,
    });
    expect(view.pulls.map((row) => [row.number, row.state, row.draft])).toEqual([
      [1, 'open', false],
      [2, 'open', true],
      [5, 'open', false],
      [3, 'merged', false],
      [4, 'closed', false],
    ]);
    expect(rowOf(view, 1)).toMatchObject({
      title: 'Pull request 1',
      updatedAt: '2026-12-09T12:00:00.000Z',
      endedAt: null,
      headSha: SHA('1'),
      htmlUrl: `https://github.com/${SLUG}/pull/1`,
      verdict: { kind: 'needsChief', headSha: SHA('1'), onOlderHead: false },
      driveCount: 2,
      ruleSync: null,
    });
    expect(rowOf(view, 2)).toMatchObject({ verdict: null, driveCount: 1 });
    expect(rowOf(view, 3)).toMatchObject({
      endedAt: '2026-12-08T09:00:00.000Z',
      verdict: { kind: 'noProof', onOlderHead: false },
    });
    expect(rowOf(view, 4)).toMatchObject({
      endedAt: '2026-12-07T09:00:00.000Z',
      verdict: null,
      driveCount: 1,
    });
    expect(rowOf(view, 5)?.verdict).toMatchObject({
      kind: 'needsChief',
      headSha: SHA('c'),
      onOlderHead: true,
    });
  });

  test("Medium: a verdict chip on a rules sync, a fork with the hub branch name read as the hub's own, or an unreadable body dropping the row: flags a rules-sync pull with its rule names and files URL", async () => {
    const syncBody = rulesSyncBody(['.claude/rules/testing.md', '.claude/rules/git/commits.md']);
    routeList([
      { number: 10, ref: 'hub/rules-sync-1796000000000', sha: SHA('d'), body: syncBody },
      { number: 11, ref: 'hub/rules-sync-1796000000001', sha: SHA('e'), body: 'edited by hand' },
      { number: 12, ref: 'hub/rules-sync-1796000000002', sha: SHA('f'), headRepo: 'mallory/shop' },
      { number: 13, ref: 'hub/rules-sync-1796000000003', sha: SHA('9'), headRepo: null },
    ]);
    await storeVerdict(10, SHA('d'), 'needsChief');
    await storeVerdict(12, SHA('f'), 'noProof');
    await fillFromGithub();

    const view = v.parse(ProjectPullsSchema, (await readPulls()).json);

    expect(rowOf(view, 10)).toMatchObject({
      verdict: null,
      ruleSync: {
        rules: ['testing', 'git/commits'],
        filesUrl: `https://github.com/${SLUG}/pull/10/files`,
      },
    });
    expect(rowOf(view, 11)).toMatchObject({
      verdict: null,
      ruleSync: { rules: null, filesUrl: `https://github.com/${SLUG}/pull/11/files` },
    });
    expect(rowOf(view, 12)).toMatchObject({ ruleSync: null, verdict: { kind: 'noProof' } });
    expect(rowOf(view, 13)?.ruleSync).toBeNull();
  });

  test('Blocker: an open pull request older than the newest 300 updated left out of the list: lists it, and every other page of open ones', async () => {
    const link = (path: string, next: number) => ({
      link: `<${GITHUB_API_ORIGIN}${path}&page=${next}>; rel="next"`,
    });
    const openPage = (first: number, next: number | null) => ({
      body: Array.from({ length: 100 }, (_, index) => pullAnswer({ number: first + index })),
      headers: next === null ? {} : link(`/repos/${SLUG}/pulls?state=open`, next),
    });
    api.route('GET', OPEN_PATH, openPage(1000, 2));
    api.route('GET', `/repos/${SLUG}/pulls?state=open&page=2`, openPage(1100, 3));
    api.route('GET', `/repos/${SLUG}/pulls?state=open&page=3`, openPage(1200, 4));
    api.route('GET', `/repos/${SLUG}/pulls?state=open&page=4`, {
      body: [pullAnswer({ number: 363, draft: true, updated: '2026-11-10T09:00:00Z' })],
    });
    api.route('GET', CLOSED_PATH, { body: [] });
    await fillFromGithub();

    const view = v.parse(ProjectPullsSchema, (await readPulls()).json);

    expect(view.pulls.length).toBe(301);
    expect(rowOf(view, 363)).toMatchObject({ state: 'open', draft: true });
    expect(view.closedTruncated).toBe(false);
  });

  test('Blocker: a cut merged and closed list reported as whole: reads three pages of it and says closedTruncated', async () => {
    const page = (number: number, next: number | null) => ({
      body: [pullAnswer({ number, state: 'closed', closed: '2026-12-01T00:00:00Z' })],
      headers:
        next === null
          ? {}
          : {
              link: `<${GITHUB_API_ORIGIN}/repos/${SLUG}/pulls?state=closed&page=${next}>; rel="next"`,
            },
    });
    api.route('GET', OPEN_PATH, { body: [] });
    api.route('GET', CLOSED_PATH, page(201, 2));
    api.route('GET', `/repos/${SLUG}/pulls?state=closed&page=2`, page(202, 3));
    api.route('GET', `/repos/${SLUG}/pulls?state=closed&page=3`, page(203, 4));
    api.route('GET', `/repos/${SLUG}/pulls?state=closed&page=4`, page(204, null));
    const requestsBefore = api.requests.length;
    await fillFromGithub();
    const readsToFill = api.requests.length - requestsBefore;

    const view = v.parse(ProjectPullsSchema, (await readPulls()).json);

    expect(view.pulls.map((row) => row.number).toSorted()).toEqual([201, 202, 203]);
    expect(view.closedTruncated).toBe(true);
    expect(readsToFill).toBe(4);
    expect(api.requests.length - requestsBefore).toBe(readsToFill);
  });

  test('Medium: closed pages read one after another: reads the pages after the first at once', async () => {
    const closedPage = (number: number, withLast: boolean) => ({
      body: [pullAnswer({ number, state: 'closed', closed: '2026-12-01T00:00:00Z' })],
      headers: withLast
        ? {
            link: [
              `<${GITHUB_API_ORIGIN}/repos/${SLUG}/pulls?state=closed&page=2>; rel="next"`,
              `<${GITHUB_API_ORIGIN}/repos/${SLUG}/pulls?state=closed&page=9>; rel="last"`,
            ].join(', '),
          }
        : {},
    });
    let arrived = 0;
    let bothArrived = (): void => undefined;
    const barrier = new Promise<void>((resolve) => {
      bothArrived = resolve;
    });
    const secondOrThird = (number: number) => async () => {
      arrived += 1;
      if (arrived === 2) bothArrived();
      await barrier;
      return closedPage(number, false);
    };
    api.route('GET', OPEN_PATH, { body: [] });
    api.route('GET', CLOSED_PATH, closedPage(301, true));
    api.route('GET', `/repos/${SLUG}/pulls?state=closed&page=2`, secondOrThird(302));
    api.route('GET', `/repos/${SLUG}/pulls?state=closed&page=3`, secondOrThird(303));
    const requestsBefore = api.requests.length;

    await fillFromGithub();

    expect(api.requests.length - requestsBefore).toBe(4);
    const view = v.parse(ProjectPullsSchema, (await readPulls()).json);
    expect(view.pulls.map((row) => row.number).toSorted()).toEqual([301, 302, 303]);
    expect(view.closedTruncated).toBe(true);
  });

  test('Medium: a failed sync shown as stale-but-fine, or the last good time lost: syncFailing is true while the last attempt failed and syncedAt stays the last good sync', async () => {
    routeList([{ number: 1 }]);
    await fillFromGithub();
    const good = v.parse(ProjectPullsSchema, (await readPulls()).json);
    expect(good).toMatchObject({ syncFailing: false });
    expect(good.syncedAt).not.toBeNull();

    await markProjectSyncFailed(world.user, world.project);
    const failing = v.parse(ProjectPullsSchema, (await readPulls()).json);

    expect(failing.syncFailing).toBe(true);
    expect(failing.syncedAt).toBe(good.syncedAt);
    await fillFromGithub();
    expect(v.parse(ProjectPullsSchema, (await readPulls()).json).syncFailing).toBe(false);
  });

  test('Medium: a hold, failed check names, proof counts or opener missing from a row: carries them from storage with no GitHub read', async () => {
    routeList([{ number: 1, sha: SHA('1') }]);
    api.route('GET', `/repos/${SLUG}/commits/${SHA('1')}/check-runs`, {
      body: {
        check_runs: [
          { id: 1, name: 'lint', status: 'completed', conclusion: 'failure' },
          { id: 2, name: 'build', status: 'completed', conclusion: 'success' },
          { id: 3, name: 'tests', status: 'completed', conclusion: 'failure' },
        ],
      },
    });
    await fillFromGithub();
    await setPullHold(world.user, world.project, 1, {
      headSha: SHA('1'),
      reason: 'GitHub refused the merge',
      recordedAt: new Date(),
    });
    await setPullHold(world.user, world.project, 1, {
      headSha: SHA('9'),
      reason: 'a hold on an older head',
      recordedAt: new Date(),
    });
    const requestsBefore = api.requests.length;

    const view = v.parse(ProjectPullsSchema, (await readPulls()).json);

    expect(rowOf(view, 1)).toMatchObject({
      holdReason: null,
      proof: null,
      openedBy: null,
      ci: { status: 'fail', failed: 2, failedChecks: ['lint', 'tests'] },
    });
    await setPullHold(world.user, world.project, 1, {
      headSha: SHA('1'),
      reason: 'GitHub refused the merge',
      recordedAt: new Date(),
    });
    expect(rowOf(v.parse(ProjectPullsSchema, (await readPulls()).json), 1)?.holdReason).toBe(
      'GitHub refused the merge',
    );
    expect(api.requests.length).toBe(requestsBefore);
  });

  test('Medium: a project the hub has not synced yet shown as having no pull requests: answers ok with syncedAt null, and no GitHub read', async () => {
    const requestsBefore = api.requests.length;

    const view = v.parse(ProjectPullsSchema, (await readPulls()).json);

    expect(view).toMatchObject({
      state: 'ok',
      syncedAt: null,
      syncFailing: false,
      pulls: [],
      closedTruncated: false,
    });
    expect(api.requests.length).toBe(requestsBefore);
  });

  test('Medium: a GitHub read or an error for a project with no repository: answers noGithub', async () => {
    const local = await newGithubProject('Local only', null);
    const requestsBefore = api.requests.length;

    const answer = await readPulls(local);

    expect(answer.status).toBe(200);
    expect(v.parse(ProjectPullsSchema, answer.json)).toMatchObject({
      projectId: local,
      slug: null,
      state: 'noGithub',
      error: null,
      pulls: [],
    });
    expect(api.requests.length).toBe(requestsBefore);
  });

  test("High: another user reading a project's pulls, verdicts and drives: 404, the same as a missing project", async () => {
    routeList([{ number: 1 }]);
    await fillFromGithub();
    expect((await readPulls(world.project, world.stranger)).status).toBe(404);
    expect((await readPulls(world.project + 100_000)).status).toBe(404);
    expect((await readPulls()).status).toBe(200);
  });
});
