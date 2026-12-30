import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../database/models';
import { startFakeGithub, git } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';
import { deliverSigned, settleDeliveries, until } from './webhookDelivery';
import { mainTipOf, READY_CHECK, readyRepositoryFiles, routeRequiredChecks } from './readyProject';

/*
 * The red-CI wake (modules/ciWake/) driven by the verdict sweep, against a real database, a real hub
 * repository and a fake GitHub REST API. Medium tier: a flow that starts agent runs, so who is
 * woken, and how often, is the contract. Each session's inbox is a recording stub, so a wake shows
 * as the text that session was sent.
 */

const SLUG = 'octo/orchard';

let h: Harness;
let api: FakeGithub;
const world = { user: 0, project: 0, repoDir: '' };
const received = new Map<string, Array<string>>();

const newSession = async (name: string, replacedBy: string | null = null): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const { setInbox } = await import('../modules/sessions/inbox');
  const id = crypto.randomUUID();
  const account = await h.newAccount(world.user);
  await Session.create({
    id,
    accountId: account,
    userId: world.user,
    agentId: await h.newAgent(world.user, { name }),
    projectId: world.project,
    replacedBySessionId: replacedBy,
  });
  received.set(id, []);
  setInbox(id, async (text) => {
    received.get(id)?.push(text);
  });
  return id;
};

beforeAll(async () => {
  api = startFakeGithub();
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
  routeRequiredChecks(api, SLUG, [READY_CHECK], { base: 'main', tip: mainTipOf(world.repoDir) });
});

afterAll(async () => {
  await h.stop();
  await api.stop();
});

const commit = async (content: string): Promise<string> => {
  await commitToBranch(world.repoDir, 'main', {
    ...readyRepositoryFiles(),
    'client/src/cart/Cart.vue': content,
  });
  return git(world.repoDir, ['rev-parse', 'refs/heads/main']);
};

type Run = {
  id: number;
  name: string;
  status: 'completed' | 'in_progress';
  conclusion: 'success' | 'failure' | null;
};

interface Pull {
  number: number;
  sha: string;
  draft?: boolean;
  runs: Array<Run>;
  unfinishedWorkflows?: number;
}

const ok = (id: number, name: string): Run => ({
  id,
  name,
  status: 'completed',
  conclusion: 'success',
});
const red = (id: number, name: string): Run => ({
  id,
  name,
  status: 'completed',
  conclusion: 'failure',
});
const running = (id: number, name: string): Run => ({
  id,
  name,
  status: 'in_progress',
  conclusion: null,
});

const open = (...pulls: Array<Pull>): void => {
  for (const pull of pulls) {
    api.route('GET', `/repos/${SLUG}/pulls/${pull.number}`, {
      body: {
        number: pull.number,
        title: `Pull request ${pull.number}`,
        state: 'open',
        updated_at: '2026-12-14T10:00:00Z',
        head: { ref: 'feature', sha: pull.sha },
        base: { ref: 'main' },
        labels: [],
        changed_files: 1,
      },
    });
    api.route('GET', `/repos/${SLUG}/pulls/${pull.number}/files`, {
      body: [{ filename: 'client/src/cart/Cart.vue', status: 'modified' }],
    });
    api.route('GET', `/repos/${SLUG}/commits/${pull.sha}/check-runs`, {
      body: { check_runs: pull.runs.map((run) => ({ ...run, app: { slug: 'github-actions' } })) },
    });
    api.route('GET', `/repos/${SLUG}/commits/${pull.sha}/status`, { body: { statuses: [] } });
    api.route('GET', `/repos/${SLUG}/actions/runs`, {
      body: {
        workflow_runs: Array.from({ length: pull.unfinishedWorkflows ?? 0 }, (_, index) => ({
          id: index + 1,
          status: 'in_progress',
        })),
      },
    });
  }
  api.route('GET', `/repos/${SLUG}/pulls`, {
    body: pulls.map((pull) => ({
      number: pull.number,
      state: 'open',
      draft: pull.draft ?? true,
      title: `Pull request ${pull.number}`,
      html_url: `https://github.com/${SLUG}/pull/${pull.number}`,
      updated_at: '2026-12-14T10:00:00Z',
      labels: [],
      head: { sha: pull.sha, ref: 'feature', repo: { full_name: SLUG } },
      base: { ref: 'main' },
    })),
  });
};

const openedBy = async (sessionId: string, prNumber: number): Promise<void> => {
  const { recordSessionPull } = await import('../modules/sessionPulls/store');
  await recordSessionPull({ userId: world.user, projectId: world.project, prNumber, sessionId });
};

const wokenHead = async (prNumber: number): Promise<string | null> =>
  (
    await sequelize.query<{ ciWokenHeadSha: string | null }>(
      `SELECT "ciWokenHeadSha" FROM "sessionPulls" WHERE "projectId" = $1 AND "prNumber" = $2`,
      { bind: [world.project, prNumber], type: QueryTypes.SELECT },
    )
  )[0]?.ciWokenHeadSha ?? null;

const { sweepVerdicts } = await import('../modules/doorVerdict/sweep');

describe('the red-CI wake', () => {
  // Bug caught: an agent that says "waiting for CI" sits idle on a red pull request overnight; the
  // wake going to the lead or the pusher instead of the opener; the same red head waking again on
  // every sweep pass; a new red head after a push not waking.
  test('Medium: red checks wake exactly the opener, once per head, with each failed job named, and a new red head wakes again', async () => {
    const opener = await newSession('Backend Engineer');
    const lead = await newSession('Director');
    const pusher = await newSession('Frontend Engineer');
    await openedBy(opener, 71);
    const first = await commit('red one');
    open({ number: 71, sha: first, runs: [ok(1, 'lint'), red(2, 'unit tests'), red(3, 'types')] });

    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(1);
    const [message = ''] = received.get(opener) ?? [];
    expect(message).toContain('#71');
    expect(message).toContain(first);
    expect(message).toMatch(/unit tests.*jobId 2/s);
    expect(message).toMatch(/types.*jobId 3/s);
    expect(message).not.toContain('lint');
    expect(received.get(lead)).toEqual([]);
    expect(received.get(pusher)).toEqual([]);
    expect(await wokenHead(71)).toBe(first);

    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(1);

    const second = await commit('red two');
    open({ number: 71, sha: second, runs: [red(4, 'unit tests')] });
    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(2);
    expect(received.get(opener)?.[1]).toContain(second);
    expect(await wokenHead(71)).toBe(second);
  });

  // Bug caught: the wake going to the session that was handed off, which no longer owns the work,
  // or to nobody once the opener was replaced.
  test('Medium: a handed-off opener is skipped and its live successor is woken', async () => {
    const successor = await newSession('Backend Engineer');
    const middle = await newSession('Backend Engineer', successor);
    const opener = await newSession('Backend Engineer', middle);
    await openedBy(opener, 72);
    const head = await commit('red handed off');
    open({ number: 72, sha: head, runs: [red(5, 'unit tests')] });

    await sweepVerdicts();
    expect(received.get(successor)).toHaveLength(1);
    expect(received.get(middle)).toEqual([]);
    expect(received.get(opener)).toEqual([]);
  });

  // Bug caught: waking on checks still running (a red job while others run, or workflow runs not
  // yet registered as jobs), or on a pull request nobody opened through pr_create.
  test('Medium: unfinished and unopened pull requests wake nobody', async () => {
    const opener = await newSession('Backend Engineer');
    await Promise.all([openedBy(opener, 74), openedBy(opener, 75)]);
    const [mixed, starting, unopened] = [
      await commit('quiet mixed'),
      await commit('quiet starting'),
      await commit('quiet unopened'),
    ];
    open(
      { number: 74, sha: mixed, runs: [red(7, 'unit tests'), running(8, 'types')] },
      { number: 76, sha: unopened, runs: [red(10, 'unit tests')] },
    );
    await sweepVerdicts();
    open({ number: 75, sha: starting, runs: [red(9, 'unit tests')], unfinishedWorkflows: 1 });
    await sweepVerdicts();
    expect(received.get(opener)).toEqual([]);
    expect(await wokenHead(76)).toBeNull();
  });

  // Bug caught: sessions told "waiting for CI" on a green pull request that never hear it passed
  // (the hub told them on red only); the pass message repeating on every sweep; a new green head
  // after a push not telling again; the lead or pusher getting it.
  test('Medium: all-pass checks message exactly the opener once per head, and a new green head messages again', async () => {
    const opener = await newSession('Backend Engineer');
    const lead = await newSession('Director');
    await openedBy(opener, 73);
    const first = await commit('green one');
    open({ number: 73, sha: first, runs: [ok(6, 'unit tests'), ok(16, 'lint')] });

    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(1);
    expect(received.get(opener)?.[0]).toContain('#73');
    expect(received.get(opener)?.[0]).toContain(first);
    expect(received.get(opener)?.[0]).toContain('none failed');
    expect(received.get(lead)).toEqual([]);
    expect(await wokenHead(73)).toBe(first);

    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(1);

    const second = await commit('green two');
    open({ number: 73, sha: second, runs: [ok(17, 'unit tests')] });
    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(2);
    expect(received.get(opener)?.[1]).toContain(second);
  });
});

const CART_MAP = JSON.stringify([
  { id: 'cart', title: 'Cart', routes: ['/cart'], paths: ['client/src/cart/**'] },
]);

const nudgedHead = async (prNumber: number): Promise<string | null> =>
  (
    await sequelize.query<{ proofNudgedHeadSha: string | null }>(
      `SELECT "proofNudgedHeadSha" FROM "sessionPulls" WHERE "projectId" = $1 AND "prNumber" = $2`,
      { bind: [world.project, prNumber], type: QueryTypes.SELECT },
    )
  )[0]?.proofNudgedHeadSha ?? null;

const commitWithMap = async (content: string): Promise<string> => {
  await commitToBranch(world.repoDir, 'main', {
    'feature-map.json': CART_MAP,
    ...readyRepositoryFiles(),
    'client/src/cart/Cart.vue': content,
  });
  routeRequiredChecks(api, SLUG, [READY_CHECK], {
    base: 'main',
    tip: mainTipOf(world.repoDir),
  });
  return git(world.repoDir, ['rev-parse', 'refs/heads/main']);
};

const driveAt = async (sha: string, route: string): Promise<void> => {
  const { appendRoute, finishDrive, insertOpenDrive } =
    await import('../modules/browserDriver/driveLog');
  const driveId = await insertOpenDrive({
    userId: world.user,
    sessionId: null,
    projectId: world.project,
    prNumber: null,
    prHeadSha: sha,
    kind: 'script',
  });
  await appendRoute(driveId, { route, at: new Date().toISOString() });
  await finishDrive(driveId, { status: 'finished', endReason: 'done', artifactId: null });
};

describe('the green-but-undriven proof nudge', () => {
  // Bug caught: a builder whose checks are green waits for a merge the hub is holding for a drive
  // it never made, and drives only after the PR sat HELD (the second drive Chief does not want);
  // the nudge repeating on every sweep; a drive made before the PR counting too little to stop it.
  test('Medium: green checks with a held proof message the opener once per head, in one message naming the undriven feature; a drive at the head sends the plain pass message, red checks the failure and no nudge', async () => {
    const opener = await newSession('Backend Engineer');
    await Promise.all([openedBy(opener, 81), openedBy(opener, 82)]);
    const first = await commitWithMap('nudge one');
    open({ number: 81, sha: first, runs: [ok(11, 'ci')] });

    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(1);
    const [message = ''] = received.get(opener) ?? [];
    expect(message).toContain('#81');
    expect(message).toContain(first);
    expect(message).toContain('cart');
    expect(message).toContain('/cart');
    expect(await nudgedHead(81)).toBe(first);
    expect(await wokenHead(81)).toBe(first);

    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(1);

    const second = await commitWithMap('nudge two');
    open({ number: 81, sha: second, runs: [ok(12, 'ci')] });
    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(2);
    expect(received.get(opener)?.[1]).toContain(second);

    const driven = await commitWithMap('nudge three');
    await driveAt(driven, '/cart');
    open({ number: 81, sha: driven, runs: [ok(13, 'ci')] });
    await sweepVerdicts();
    expect(received.get(opener)).toHaveLength(3);
    expect(received.get(opener)?.[2]).toContain('none failed');
    expect(received.get(opener)?.[2]).not.toContain('not driven');

    const failing = await commitWithMap('nudge four');
    open({ number: 82, sha: failing, runs: [red(14, 'ci')] });
    await sweepVerdicts();
    expect(received.get(opener)?.filter((text) => text.includes('are green'))).toHaveLength(2);
    expect(await nudgedHead(82)).toBeNull();
  });
});

describe('the red-CI wake on a check delivery', () => {
  test('Medium: a signed check_run delivery wakes the opener of the red pull request without a sweep, once', async () => {
    const { storePull } = await import('../modules/githubPulls');
    const { listedPullOf } = await import('../modules/pullList/githubPulls');
    const opener = await newSession('Backend Engineer');
    await openedBy(opener, 91);
    const head = await commit('red by delivery');
    open({ number: 91, sha: head, runs: [ok(11, 'lint'), red(12, 'unit tests')] });
    await storePull(
      world.user,
      world.project,
      listedPullOf({
        number: 91,
        state: 'open',
        draft: false,
        updated_at: '2026-12-24T10:00:00Z',
        head: { sha: head, ref: 'feature' },
        base: { ref: 'main' },
      }),
    );
    const delivery = {
      action: 'completed',
      repository: { full_name: SLUG },
      check_run: { head_sha: head },
    };

    await deliverSigned(world.user, 'check_run', delivery);
    await until(() => (received.get(opener)?.length ?? 0) === 1, 8_000);
    await deliverSigned(world.user, 'check_run', delivery);
    await settleDeliveries();

    expect(received.get(opener)).toHaveLength(1);
    expect(received.get(opener)?.[0]).toMatch(/unit tests.*jobId 12/s);
    expect(await wokenHead(91)).toBe(head);
  });
});
