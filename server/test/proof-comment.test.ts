import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../database/models';
import { startFakeGithub, git } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { commitToBranch, startHarness } from './harness';
import { mainTipOf, READY_CHECK, readyRepositoryFiles, routeRequiredChecks } from './readyProject';
import type { Harness } from './harness';

const MAP = JSON.stringify([
  { id: 'cart', title: 'Cart', routes: ['/cart'], paths: ['client/src/cart/**'] },
]);
const HUB = 'https://hub.test';
const ME = 'chief';

interface World {
  slug: string;
  project: number;
  repoDir: string;
}

let h: Harness;
let api: FakeGithub;
let user = 0;
const orchard: World = { slug: 'octo/orchard', project: 0, repoDir: '' };
const grove: World = { slug: 'octo/grove', project: 0, repoDir: '' };

interface Comment {
  id: number;
  body: string;
  user: { login: string };
}

const comments = new Map<string, Array<Comment>>();
let nextCommentId = 5000;
const commentsOf = (slug: string, number: number): Array<Comment> =>
  comments.get(`${slug}#${number}`) ?? [];

const serveComments = (slug: string, number: number): void => {
  const key = `${slug}#${number}`;
  comments.set(key, comments.get(key) ?? []);
  api.route('GET', `/repos/${slug}/issues/${number}/comments`, () => ({
    body: comments.get(key),
  }));
  api.route('POST', `/repos/${slug}/issues/${number}/comments`, (body) => {
    nextCommentId += 1;
    const made: Comment = {
      id: nextCommentId,
      body: (body as { body: string }).body,
      user: { login: ME },
    };
    comments.get(key)?.push(made);
    serveEdit(slug, made);
    return { status: 201, body: { id: made.id } };
  });
};

const serveEdit = (slug: string, comment: Comment): void => {
  api.route('PATCH', `/repos/${slug}/issues/comments/${comment.id}`, (body) => {
    comment.body = (body as { body: string }).body;
    return { body: { id: comment.id } };
  });
};

beforeAll(async () => {
  Bun.env['APP_ENV'] = 'production';
  Bun.env['HUB_PUBLIC_URL'] = HUB;
  api = startFakeGithub();
  routeRequiredChecks(api, orchard.slug, [READY_CHECK], {
    base: 'main',
    tip: () => mainTipOf(orchard.repoDir)(),
  });
  routeRequiredChecks(api, grove.slug, [READY_CHECK], {
    base: 'main',
    tip: () => mainTipOf(grove.repoDir)(),
  });
  h = await startHarness({ githubApi: api.url });
  user = await h.newUser();
  await h.newGitToken(user);
  api.route('GET', '/user', { body: { login: ME } });
  const { default: Project } = await import('../database/models/Project');
  const { repoPath } = await import('../modules/worktrees/paths');
  for (const name of ['orchard', 'grove']) {
    await h.fixtureRepo('octo', name);
    const made = await h.newHubProject(user, name);
    const slug = `octo/${name}`;
    await Project.update({ githubUrl: `https://github.com/${slug}` }, { where: { id: made.id } });
    Object.assign(name === 'orchard' ? orchard : grove, {
      project: made.id,
      repoDir: repoPath(made.id),
    });
  }
});

afterAll(async () => {
  delete Bun.env['APP_ENV'];
  delete Bun.env['HUB_PUBLIC_URL'];
  await h.stop();
  await api.stop();
});

const commit = async (world: World, content: string): Promise<string> => {
  await commitToBranch(world.repoDir, 'main', {
    'feature-map.json': MAP,
    ...readyRepositoryFiles(),
    'client/src/cart/Cart.vue': content,
  });
  return git(world.repoDir, ['rev-parse', 'refs/heads/main']);
};

const openPulls = (world: World, pulls: Array<{ number: number; sha: string }>): void => {
  for (const pull of pulls) {
    serveComments(world.slug, pull.number);
    api.route('GET', `/repos/${world.slug}/pulls/${pull.number}`, {
      body: {
        number: pull.number,
        title: `Pull request ${pull.number}`,
        state: 'open',
        updated_at: '2026-12-10T10:00:00Z',
        head: { ref: 'feature', sha: pull.sha },
        base: { ref: 'main' },
        labels: [],
        changed_files: 1,
      },
    });
    api.route('GET', `/repos/${world.slug}/pulls/${pull.number}/files`, {
      body: [{ filename: 'client/src/cart/Cart.vue', status: 'modified' }],
    });
    api.route('GET', `/repos/${world.slug}/commits/${pull.sha}/check-runs`, {
      body: {
        check_runs: [
          {
            id: 1,
            name: 'ci',
            app: { slug: 'github-actions' },
            status: 'completed',
            conclusion: 'success',
          },
        ],
      },
    });
    api.route('GET', `/repos/${world.slug}/commits/${pull.sha}/status`, {
      body: { statuses: [] },
    });
  }
  api.route('GET', `/repos/${world.slug}/actions/runs`, { body: { workflow_runs: [] } });
  api.route('GET', `/repos/${world.slug}/pulls`, {
    body: pulls.map((pull) => ({
      number: pull.number,
      state: 'open',
      title: `Pull request ${pull.number}`,
      html_url: `https://github.com/${world.slug}/pull/${pull.number}`,
      updated_at: '2026-12-10T10:00:00Z',
      labels: [],
      head: { sha: pull.sha, ref: 'feature', repo: { full_name: world.slug } },
      base: { ref: 'main' },
    })),
  });
};

const writesSince = (mark: number): Array<string> =>
  api.requests
    .slice(mark)
    .flatMap((request) => (request.method === 'GET' ? [] : [`${request.method} ${request.path}`]));

const { sweepVerdicts } = await import('../modules/doorVerdict/sweep');

describe('the proof comment', () => {
  test('Medium: one comment holds the proof link and the verdict at the head, edited in place after a push, and left alone when nothing changed', async () => {
    const first = await commit(orchard, 'v1');
    openPulls(orchard, [{ number: 71, sha: first }]);
    await sweepVerdicts();
    const [posted, ...others] = commentsOf(orchard.slug, 71);
    expect(others).toEqual([]);
    expect(
      posted?.body.startsWith(`<!-- ai-hub:pr-proof project=${orchard.project} pr=71 -->`),
    ).toBe(true);
    expect(posted?.body).toContain(`${HUB}/projects/${orchard.project}/pulls/71`);
    expect(posted?.body).toContain('No proof yet');
    expect(posted?.body).toContain(first);

    const second = await commit(orchard, 'v2');
    openPulls(orchard, [{ number: 71, sha: second }]);
    await sweepVerdicts();
    expect(commentsOf(orchard.slug, 71).map((comment) => comment.id)).toEqual([posted?.id ?? 0]);
    expect(commentsOf(orchard.slug, 71)[0]?.body).toContain(second);
    expect(commentsOf(orchard.slug, 71)[0]?.body).not.toContain(first);

    const mark = api.requests.length;
    await sweepVerdicts();
    expect(writesSince(mark)).toEqual([]);
  });

  test('High: an event run and a sweep pass on one pull request posting two proof comments', async () => {
    const sha = await commit(orchard, 'v-race');
    openPulls(orchard, [{ number: 75, sha }]);
    const { default: Project } = await import('../database/models/Project');
    const row = await Project.findByPk(orchard.project);
    const before = row?.gitApprovals;
    await row?.update({ gitApprovals: { ...before, merge: 'gated' } as never });
    try {
      const { evaluatePull } = await import('../modules/autoMerge');
      await Promise.all([
        sweepVerdicts(),
        evaluatePull(user, orchard.project, 75),
        evaluatePull(user, orchard.project, 75),
      ]);
      expect(commentsOf(orchard.slug, 75)).toHaveLength(1);
    } finally {
      await row?.update({ gitApprovals: before as never });
    }
  });

  test("High: a lost row finds the hub's own marked comment instead of posting another, and never edits anyone else's", async () => {
    const sha = await commit(orchard, 'v3');
    openPulls(orchard, [{ number: 72, sha }]);
    const stranger: Comment = {
      id: 4001,
      body: `<!-- ai-hub:pr-proof project=${orchard.project} pr=72 -->\nnot the hub's`,
      user: { login: 'someone-else' },
    };
    comments.set(`${orchard.slug}#72`, [stranger]);
    serveEdit(orchard.slug, stranger);
    await sweepVerdicts();
    expect(stranger.body).toContain("not the hub's");
    const own = commentsOf(orchard.slug, 72).find((comment) => comment.user.login === ME);
    expect(commentsOf(orchard.slug, 72)).toHaveLength(2);

    await sequelize.query(
      `DELETE FROM "prProofComments" WHERE "projectId" = $1 AND "prNumber" = 72`,
      {
        bind: [orchard.project],
      },
    );
    const mark = api.requests.length;
    await sweepVerdicts();
    expect(commentsOf(orchard.slug, 72)).toHaveLength(2);
    expect(writesSince(mark)).toEqual([
      `PATCH /repos/${orchard.slug}/issues/comments/${own?.id ?? 0}`,
    ]);
  });

  test('Medium: a refused write is kept as a failure, stops further comment writes for that pass, leaves the verdicts, and clears once it works', async () => {
    const sha = await commit(grove, 'v4');
    openPulls(grove, [
      { number: 81, sha },
      { number: 82, sha },
    ]);
    api.route('POST', `/repos/${grove.slug}/issues/81/comments`, {
      status: 403,
      body: { message: 'Resource not accessible by personal access token' },
    });
    const mark = api.requests.length;
    await sweepVerdicts();
    const attempts = writesSince(mark).filter((write) =>
      write.startsWith(`POST /repos/${grove.slug}/`),
    );
    expect(attempts).toHaveLength(1);
    const rows = await sequelize.query<{ prNumber: number; failure: string | null }>(
      `SELECT "prNumber", "failure" FROM "prProofComments" WHERE "projectId" = $1`,
      { bind: [grove.project], type: QueryTypes.SELECT },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.failure).toContain('not allowed');
    expect(commentsOf(grove.slug, 81)).toEqual([]);
    const verdicts = await sequelize.query(
      `SELECT 1 FROM "prDoorVerdicts" WHERE "projectId" = $1`,
      { bind: [grove.project], type: QueryTypes.SELECT },
    );
    expect(verdicts).toHaveLength(2);

    serveComments(grove.slug, 81);
    await sweepVerdicts();
    expect(commentsOf(grove.slug, 81)).toHaveLength(1);
    expect(commentsOf(grove.slug, 82)).toHaveLength(1);
    const after = await sequelize.query<{ failure: string | null }>(
      `SELECT "failure" FROM "prProofComments" WHERE "projectId" = $1`,
      { bind: [grove.project], type: QueryTypes.SELECT },
    );
    expect(after.map((row) => row.failure)).toEqual([null, null]);
  });

  test.each([
    ['HUB_PUBLIC_URL is unset', 'HUB_PUBLIC_URL', ''],
    ['HUB_PUBLIC_URL holds a path', 'HUB_PUBLIC_URL', 'https://hub.test/app'],
    ['APP_ENV is not production', 'APP_ENV', 'development'],
  ])('Medium: no comment is posted when %s', async (_name, variable, value) => {
    const kept = Bun.env[variable];
    Bun.env[variable] = value;
    try {
      const sha = await commit(orchard, `off-${variable}-${value}`);
      openPulls(orchard, [{ number: 90, sha }]);
      const mark = api.requests.length;
      await sweepVerdicts();
      expect(commentsOf(orchard.slug, 90)).toEqual([]);
      expect(
        api.requests.slice(mark).filter((request) => request.path.includes('/comments')),
      ).toEqual([]);
    } finally {
      Bun.env[variable] = kept;
    }
  });

  test('High: over several projects the sweep writes nothing to GitHub but the one comment per pull request', async () => {
    const sha = await commit(orchard, 'v9');
    openPulls(orchard, [
      { number: 71, sha },
      { number: 72, sha },
    ]);
    await sweepVerdicts();
    const written = api.requests.filter((request) => request.method !== 'GET');
    const commentWrite = /^\/repos\/octo\/(orchard|grove)\/issues\/(\d+\/comments|comments\/\d+)$/u;
    expect(written.filter((request) => !commentWrite.test(request.path))).toEqual([]);
    expect(
      written.every((request) => request.method === 'POST' || request.method === 'PATCH'),
    ).toBe(true);
    for (const held of comments.values()) {
      expect(held.filter((comment) => comment.user.login === ME).length).toBeLessThanOrEqual(1);
    }
  });
});
