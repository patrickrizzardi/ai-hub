import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../database/models';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import { whenCoalescedWorkSettles } from '../modules/githubEvents';
import { syncOpenPulls } from '../modules/githubPulls';
import { setRowUpdatePublisher } from '../modules/library/rowUpdated';
import { snapshotOf } from '../modules/sessions';
import { gitTokenOf } from '../modules/worktrees/project';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { deliverSigned, settleDeliveries } from './webhookDelivery';

/*
 * The stored pull requests (modules/githubPulls) kept fresh by signed deliveries, against a real
 * database and a fake GitHub REST API. High tier: the panel and the session menu show what is
 * stored, so a delivery lost, applied out of order or applied twice shows a wrong pull request.
 */

const SLUG = 'octo/store';
const SHA = (digit: string): string => digit.repeat(40);

let h: Harness;
let api: FakeGithub;
const world = { user: 0, project: 0 };
const pushed: Array<Extract<RowUpdatedMessage, { kind: 'pull' }>> = [];

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url });
  world.user = await h.newUser();
  await h.newGitToken(world.user);
  world.project = (await h.newHubProject(world.user, 'Store')).id;
  const { default: Project } = await import('../database/models/Project');
  await Project.update(
    { githubUrl: `https://github.com/${SLUG}` },
    { where: { id: world.project } },
  );
  setRowUpdatePublisher((_userId, message) => {
    if (message.type === 'rowUpdated' && message.kind === 'pull') pushed.push(message);
  });
});

afterAll(async () => {
  await settleDeliveries();
  await h.stop();
  await api.stop();
});

beforeEach(async () => {
  pushed.length = 0;
  await sequelize.query(`DELETE FROM "githubPulls" WHERE "projectId" = $1`, {
    bind: [world.project],
  });
  await sequelize.query(`DELETE FROM "githubPullSyncs" WHERE "projectId" = $1`, {
    bind: [world.project],
  });
});

const pullPayload = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  state: 'open',
  title: `Pull request ${number}`,
  draft: false,
  html_url: `https://github.com/${SLUG}/pull/${number}`,
  updated_at: '2026-12-24T10:00:00Z',
  merged_at: null,
  closed_at: null,
  labels: [],
  head: { sha: SHA('a'), ref: `feature-${number}`, repo: { full_name: SLUG } },
  base: { ref: 'main' },
  ...extra,
});

const deliverPull = async (action: string, pull: object): ReturnType<typeof deliverSigned> =>
  deliverSigned(world.user, 'pull_request', {
    action,
    repository: { full_name: SLUG },
    pull_request: pull,
  });

const storedRow = async (number: number) =>
  (
    await sequelize.query<{ state: string; title: string; draft: boolean; headSha: string }>(
      `SELECT "state", "title", "draft", "headSha" FROM "githubPulls"
        WHERE "projectId" = $1 AND "number" = $2`,
      { bind: [world.project, number], type: QueryTypes.SELECT },
    )
  )[0];

const routeChecks = (sha: string, runs: Array<object>, workflows: Array<object> = []): void => {
  api.route('GET', `/repos/${SLUG}/commits/${sha}/check-runs`, {
    body: {
      check_runs: runs.map((run, index) => ({
        id: index + 1,
        app: { slug: 'github-actions' },
        ...run,
      })),
    },
  });
  api.route('GET', `/repos/${SLUG}/commits/${sha}/status`, { body: { statuses: [] } });
  api.route('GET', `/repos/${SLUG}/actions/runs`, { body: { workflow_runs: workflows } });
};

describe('a pull_request delivery', () => {
  test('High: a delivery stored twice, pushed twice, or an older one overwriting a newer: stores the row, pushes once, ignores the older and the repeat', async () => {
    const opened = await deliverPull('opened', pullPayload(1));
    expect(opened).toEqual({ status: 202, handled: true });
    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.row).toMatchObject({
      projectId: world.project,
      pull: {
        number: 1,
        state: 'open',
        title: 'Pull request 1',
        headRef: 'feature-1',
        baseRef: 'main',
      },
    });

    await deliverPull('opened', pullPayload(1));
    expect(pushed).toHaveLength(1);

    await deliverPull(
      'edited',
      pullPayload(1, { title: 'Renamed', updated_at: '2026-12-24T10:05:00Z' }),
    );
    await deliverPull(
      'edited',
      pullPayload(1, { title: 'Stale', updated_at: '2026-12-24T10:01:00Z' }),
    );
    expect((await storedRow(1))?.title).toBe('Renamed');
    expect(pushed).toHaveLength(2);

    await deliverPull(
      'closed',
      pullPayload(1, {
        state: 'closed',
        merged_at: '2026-12-24T10:09:00Z',
        closed_at: '2026-12-24T10:09:00Z',
        updated_at: '2026-12-24T10:09:00Z',
        merged: true,
      }),
    );
    expect((await storedRow(1))?.state).toBe('merged');
    expect(pushed.at(-1)?.row.pull).toMatchObject({
      state: 'merged',
      endedAt: '2026-12-24T10:09:00.000Z',
    });
  });

  test('Medium: the pulls list asking GitHub: serves a delivered pull request from the database with no GitHub call', async () => {
    await deliverPull('opened', pullPayload(2));
    const requestsBefore = api.requests.length;

    const answer = await h.api(world.user, 'GET', `/api/v1/projects/${world.project}/pulls`);

    expect(answer.status).toBe(200);
    expect(
      (answer.json as { pulls: Array<{ number: number }> }).pulls.map((row) => row.number),
    ).toEqual([2]);
    expect(api.requests.length).toBe(requestsBefore);
  });
});

describe('a check delivery', () => {
  test('High: CI of the head left stale after a delivery: recomputes the stored CI once for a burst, and pushes the change', async () => {
    await deliverPull(
      'opened',
      pullPayload(3, { head: { sha: SHA('b'), ref: 'f3', repo: { full_name: SLUG } } }),
    );
    pushed.length = 0;
    routeChecks(SHA('b'), [{ name: 'build', status: 'completed', conclusion: 'failure' }]);
    const delivery = {
      action: 'completed',
      repository: { full_name: SLUG },
      check_run: { head_sha: SHA('b') },
    };

    await deliverSigned(world.user, 'check_run', delivery);
    await deliverSigned(world.user, 'check_run', delivery);
    await deliverSigned(world.user, 'check_run', delivery);
    await whenCoalescedWorkSettles();

    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.row.pull.ci).toMatchObject({
      status: 'fail',
      failed: 1,
      passed: 0,
      headSha: SHA('b'),
      failedChecks: ['build'],
    });
    expect(
      api.requests.filter(({ path }) =>
        path.startsWith(`/repos/${SLUG}/commits/${SHA('b')}/check-runs`),
      ),
    ).toHaveLength(1);
  });
});

describe('a hold the auto-merge sweep puts on a pull request', () => {
  test('High: a hold kept only in sweep memory, or one left after it ends, or a change nobody is told of: stores the reason, pushes it, and clears and pushes when the hold ends', async () => {
    await deliverPull('opened', pullPayload(6));
    pushed.length = 0;
    const { setPullHold, replaceProjectHolds } = await import('../modules/githubPulls/holds');
    const hold = { headSha: SHA('a'), reason: 'GitHub refused the merge', recordedAt: new Date() };

    await setPullHold(world.user, world.project, 6, hold);
    await setPullHold(world.user, world.project, 6, hold);

    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.row.pull).toMatchObject({
      number: 6,
      holdReason: 'GitHub refused the merge',
    });
    const listed = (await h.api(world.user, 'GET', `/api/v1/projects/${world.project}/pulls`))
      .json as { pulls: Array<{ number: number; holdReason: string | null }> };
    expect(listed.pulls.find((row) => row.number === 6)?.holdReason).toBe(
      'GitHub refused the merge',
    );

    await replaceProjectHolds(world.user, world.project, new Map());

    expect(pushed).toHaveLength(2);
    expect(pushed[1]?.row.pull.holdReason).toBeNull();
  });
});

describe('the backup for a lost delivery', () => {
  test('High: a pull request merged with its delivery lost shown open for good: the sweep asks GitHub about the stored-open one it no longer lists and stores it merged', async () => {
    await deliverPull(
      'opened',
      pullPayload(4, { head: { sha: SHA('c'), ref: 'f4', repo: { full_name: SLUG } } }),
    );
    api.route('GET', `/repos/${SLUG}/pulls?state=open&sort=updated&direction=desc&per_page=100`, {
      body: [],
    });
    api.route('GET', `/repos/${SLUG}/pulls?state=closed&sort=updated&direction=desc&per_page=100`, {
      body: [],
    });
    api.route('GET', `/repos/${SLUG}/pulls/4`, {
      body: pullPayload(4, {
        state: 'closed',
        merged_at: '2026-12-24T11:00:00Z',
        closed_at: '2026-12-24T11:00:00Z',
        updated_at: '2026-12-24T11:00:00Z',
        head: { sha: SHA('c'), ref: 'f4', repo: { full_name: SLUG } },
      }),
    });

    await syncOpenPulls({
      userId: world.user,
      projectId: world.project,
      slug: SLUG,
      token: await gitTokenOf(world.user),
      readCiSnapshot: async (headSha) => snapshotOf(await gitTokenOf(world.user), SLUG, headSha),
    });

    expect((await storedRow(4))?.state).toBe('merged');
    expect(pushed.at(-1)?.row.pull).toMatchObject({ number: 4, state: 'merged' });
  });
});
