import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import { sequelize } from '../database/models';
import { startFakeGithub, git } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { commitToBranch, startHarness } from './harness';
import { READY_CHECK, readyRepositoryFiles, routeRequiredChecks } from './readyProject';
import type { Harness } from './harness';

/*
 * The verdict sweep (modules/doorVerdict/sweep.ts) and its recompute (refresh.ts) against a real
 * database, a real hub repository holding the feature map and a fake GitHub REST API. Medium tier:
 * a flow that spends the owner's GitHub requests, so what it must not do (read a current pull
 * request again) matters as much as what it must.
 */

const SLUG = 'octo/orchard';
const MAP = JSON.stringify([
  { id: 'cart', title: 'Cart', routes: ['/cart'], paths: ['client/src/cart/**'] },
]);

let h: Harness;
let api: FakeGithub;
const pushed: Array<RowUpdatedMessage> = [];
const world = { user: 0, project: 0, repoDir: '' };

beforeAll(async () => {
  api = startFakeGithub();
  routeRequiredChecks(api, SLUG);
  h = await startHarness({ githubApi: api.url });
  world.user = await h.newUser();
  await h.newGitToken(world.user);
  await h.fixtureRepo('octo', 'orchard');
  const made = await h.newHubProject(world.user, 'Orchard');
  world.project = made.id;
  const { default: Project } = await import('../database/models/Project');
  await Project.update({ githubUrl: `https://github.com/${SLUG}` }, { where: { id: made.id } });
  const { repoPath } = await import('../modules/worktrees/paths');
  world.repoDir = repoPath(made.id);
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher((_user, message) => {
    if (message.type === 'rowUpdated' && message.kind === 'pullVerdict') pushed.push(message);
  });
});

afterAll(async () => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher(() => undefined);
  await h.stop();
  await api.stop();
});

const commit = async (content: string): Promise<string> => {
  await commitToBranch(world.repoDir, 'main', {
    'feature-map.json': MAP,
    ...readyRepositoryFiles(),
    'client/src/cart/Cart.vue': content,
  });
  return git(world.repoDir, ['rev-parse', 'refs/heads/main']);
};

interface Pull {
  number: number;
  sha: string;
  labels?: Array<string>;
  checks?: number;
  pendingChecks?: number;
  unfinishedRuns?: number;
  headRef?: string;
  baseRef?: string;
}

const listed: Array<Pull> = [];

const routePull = (pull: Pull): void => {
  api.route('GET', `/repos/${SLUG}/pulls/${pull.number}`, {
    body: {
      number: pull.number,
      title: `Pull request ${pull.number}`,
      state: 'open',
      head: { ref: 'feature', sha: pull.sha },
      base: { ref: pull.baseRef ?? 'main' },
      labels: (pull.labels ?? []).map((name) => ({ name })),
      changed_files: 1,
    },
  });
  api.route('GET', `/repos/${SLUG}/pulls/${pull.number}/files`, {
    body: [{ filename: 'client/src/cart/Cart.vue', status: 'modified' }],
  });
  api.route('GET', `/repos/${SLUG}/commits/${pull.sha}/check-runs`, {
    body: {
      check_runs: Array.from({ length: pull.checks ?? 1 }, (_, index) => ({
        id: index + 1,
        name: `ci ${index + 1}`,
        app: { slug: 'github-actions' },
        ...(index < (pull.pendingChecks ?? 0)
          ? { status: 'in_progress', conclusion: null }
          : { status: 'completed', conclusion: 'success' }),
      })),
    },
  });
  api.route('GET', `/repos/${SLUG}/commits/${pull.sha}/status`, { body: { statuses: [] } });
  api.route('GET', `/repos/${SLUG}/actions/runs`, {
    body: {
      workflow_runs: Array.from({ length: pull.unfinishedRuns ?? 0 }, (_, index) => ({
        id: index + 1,
        status: 'in_progress',
      })),
    },
  });
};

// GitHub now: these pull requests are open, in this state.
const open = (...pulls: Array<Pull>): void => {
  listed.splice(0, listed.length, ...pulls);
  for (const pull of pulls) routePull(pull);
  api.route('GET', `/repos/${SLUG}/pulls`, {
    body: pulls.map((pull) => ({
      number: pull.number,
      state: 'open',
      title: `Pull request ${pull.number}`,
      html_url: `https://github.com/${SLUG}/pull/${pull.number}`,
      updated_at: '2026-12-09T10:00:00Z',
      labels: (pull.labels ?? []).map((name) => ({ name })),
      head: { sha: pull.sha, ref: pull.headRef ?? 'feature', repo: { full_name: SLUG } },
      base: { ref: pull.baseRef ?? 'main' },
    })),
  });
};

const pullReads = (number: number): number =>
  api.requests.filter((request) => request.path === `/repos/${SLUG}/pulls/${number}`).length;

const storedHeads = async (number: number): Promise<Array<string>> =>
  (
    await sequelize.query<{ headSha: string }>(
      `SELECT "headSha" FROM "prDoorVerdicts" WHERE "projectId" = $1 AND "prNumber" = $2`,
      { bind: [world.project, number], type: QueryTypes.SELECT },
    )
  ).map((row) => row.headSha);

const { sweepVerdicts } = await import('../modules/doorVerdict/sweep');
const { refreshVerdict } = await import('../modules/doorVerdict/refresh');

describe('the verdict sweep', () => {
  // Bug caught: a pull request nobody opens never gets a verdict; a push never replaces one; a
  // current pull request is read again every pass and spends the token's hourly requests; a rules
  // sync pull request, which shows no verdict, is computed for nothing.
  test('Medium: a pull request nobody opens gets a verdict, a push or a label change a new one, and a current one is not read again', async () => {
    const first = await commit('v1');
    const second = await commit('v2');
    open(
      { number: 61, sha: first },
      { number: 62, sha: first },
      { number: 63, sha: first },
      { number: 64, sha: first, headRef: 'hub/rules-sync-1' },
    );
    pushed.length = 0;
    const firstPass = await sweepVerdicts();
    expect(firstPass).toMatchObject({ projects: 1, listed: 4, refreshed: 3 });
    expect(await storedHeads(61)).toEqual([first]);
    expect(await storedHeads(64)).toEqual([]);
    expect(pushed.map((message) => message.kind)).toEqual([
      'pullVerdict',
      'pullVerdict',
      'pullVerdict',
    ]);
    expect(pushed[0]).toMatchObject({
      type: 'rowUpdated',
      kind: 'pullVerdict',
      row: {
        projectId: world.project,
        prNumber: 61,
        verdict: { kind: 'noProof', headSha: first, onOlderHead: false },
      },
    });

    open(
      { number: 61, sha: first, labels: ['Money'] },
      { number: 62, sha: first },
      { number: 63, sha: second },
      { number: 64, sha: first, headRef: 'hub/rules-sync-1' },
    );
    const readsBefore = { 61: pullReads(61), 62: pullReads(62), 63: pullReads(63) };
    const secondPass = await sweepVerdicts();
    expect(secondPass.refreshed).toBe(2);
    expect(pullReads(62)).toBe(readsBefore[62]);
    expect(pullReads(61)).toBeGreaterThan(readsBefore[61]);
    expect(pullReads(63)).toBeGreaterThan(readsBefore[63]);
    expect((await storedHeads(63)).toSorted()).toEqual([first, second].toSorted());
    const relabelled = await h.api(
      world.user,
      'GET',
      `/api/v1/projects/${world.project}/pulls/61/door-verdicts`,
    );
    expect(relabelled.json[0]).toMatchObject({ verdict: 'needsChief', headSha: first });
  });

  // Bug caught (High): a verdict judged against one base kept for a pull request retargeted to
  // another, whose required checks and doors were never read.
  test('High: a pull request retargeted to another base keeping the verdict judged against the old one', async () => {
    const sha = await commit('v-retarget');
    routeRequiredChecks(api, SLUG, [READY_CHECK], 'release');
    open({ number: 65, sha });
    await sweepVerdicts();
    const before = pullReads(65);
    expect((await sweepVerdicts()).refreshed).toBe(0);
    expect(pullReads(65)).toBe(before);

    open({ number: 65, sha, baseRef: 'release' });
    expect((await sweepVerdicts()).refreshed).toBe(1);
    const stored = await h.api(
      world.user,
      'GET',
      `/api/v1/projects/${world.project}/pulls/65/door-verdicts`,
    );
    expect(stored.json[0]).toMatchObject({ headSha: sha, baseRef: 'release' });
  });

  // Bug caught: a verdict taken while CI ran stays "CI pending" for good, or a pass keeps reading
  // a pull request whose CI has settled.
  test('Medium: a verdict taken while CI ran is read again until CI settles, then left alone', async () => {
    const sha = await commit('v3');
    open({ number: 65, sha, unfinishedRuns: 1 });
    await sweepVerdicts();
    const afterFirst = pullReads(65);
    await sweepVerdicts();
    expect(pullReads(65)).toBeGreaterThan(afterFirst);
    open({ number: 65, sha });
    await sweepVerdicts();
    const settled = pullReads(65);
    await sweepVerdicts();
    expect(pullReads(65)).toBe(settled);
  });

  // Bug caught: a check still pending (a check app has no workflow run) leaves its verdict "CI has
  // not finished" for good once the check completes.
  test('Medium: a verdict taken with a pending check is read again until the check completes', async () => {
    const sha = await commit('v5');
    open({ number: 70, sha, pendingChecks: 1 });
    await sweepVerdicts();
    const afterFirst = pullReads(70);
    await sweepVerdicts();
    expect(pullReads(70)).toBeGreaterThan(afterFirst);
    open({ number: 70, sha });
    await sweepVerdicts();
    const settled = pullReads(70);
    await sweepVerdicts();
    expect(pullReads(70)).toBe(settled);
  });

  // Bug caught: a head read before its checks registered stays checkless for good, or a repository
  // that has no CI is read again every pass for ever.
  test('Medium: a head read before its checks registered is read again only within the registering window', async () => {
    const sha = await commit('v4');
    open({ number: 66, sha, checks: 0 });
    const start = new Date();
    await sweepVerdicts(start);
    const afterFirst = pullReads(66);
    await sweepVerdicts(new Date(start.getTime() + 60_000));
    expect(pullReads(66)).toBeGreaterThan(afterFirst);
    const afterWindow = pullReads(66);
    await sweepVerdicts(new Date(start.getTime() + 20 * 60_000));
    expect(pullReads(66)).toBe(afterWindow);
  });

  // Bug caught: a spent rate limit (or a refused token) throws out of the pass and stops the
  // timer chain for good, or the pass goes on spending the token's requests on every other pull
  // request after GitHub said no.
  test('Medium: a rate-limited pass ends quietly, spends no more requests, and the next pass carries on', async () => {
    const sha = await commit('v5');
    open({ number: 67, sha }, { number: 68, sha });
    api.route('GET', `/repos/${SLUG}/pulls/67`, {
      status: 429,
      body: { message: 'rate limit' },
      headers: { 'x-ratelimit-remaining': '0' },
    });
    const limited = await sweepVerdicts();
    expect(limited).toMatchObject({ refreshed: 1 });
    expect(pullReads(68)).toBe(0);
    expect(await storedHeads(68)).toEqual([]);

    open({ number: 67, sha }, { number: 68, sha });
    await sweepVerdicts();
    expect(await storedHeads(67)).toEqual([sha]);
    expect(await storedHeads(68)).toEqual([sha]);
  });
});

describe('refreshing one verdict', () => {
  // Bug caught: a burst of asks (a push and a label change, a sweep and a person) computes the same
  // pull request in parallel, spending the requests on the same answer, or one made after the
  // running read passed the head is lost.
  test('Medium: asks made while a verdict is computed run it once more, however many', async () => {
    const sha = await commit('v6');
    open({ number: 69, sha });
    const results = await Promise.all([
      refreshVerdict(world.user, world.project, 69),
      refreshVerdict(world.user, world.project, 69),
      refreshVerdict(world.user, world.project, 69),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    // two reads of the pull request in each compute: before and after (the head must not move)
    expect(pullReads(69)).toBe(4);
  });
});
