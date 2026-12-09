import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../database/models';
import { saveVerdict } from '../modules/doorVerdict/store';
import { ProjectPullsSchema } from '../../shared/validation/PullList';
import type { ProjectPulls } from '../../shared/validation/PullList';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { startHarness } from './harness';
import type { Harness } from './harness';

const SLUG = 'octo/shop';
const LIST_PATH = `/repos/${SLUG}/pulls?state=all&sort=updated&direction=desc&per_page=100`;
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
  api.route('GET', LIST_PATH, { body: pulls.map(pullAnswer) });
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
      changedFileCount: 0,
      changedFiles: [],
      labels: [],
      ci: null,
      touchedEntries: [],
      featureMap: { state: 'missing', entryIds: [] },
      drives: [],
    },
  });

const insertDrive = async (number: number, sha: string, status: string): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "browserDrives" ("userId", "sessionId", "projectId", "prNumber", "prHeadSha", "status", "endedAt")
     VALUES ($1, $2, $3, $4, $5, $6, ${status === 'open' ? 'NULL' : 'now()'})`,
    {
      type: QueryTypes.INSERT,
      bind: [world.user, world.session, world.project, number, sha, status],
    },
  );
};

describe('the pull request list of a project', () => {
  // Bug caught (Medium): a state mixed up (merged read as closed), a verdict or drive count of
  // another head or pull request, a verdict computed or GitHub read per pull request on a list read.
  test('lists open, draft, merged and closed pulls with the stored verdict and the finished drives of any head', async () => {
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
    const requestsBefore = api.requests.length;

    const answer = await readPulls();

    expect(answer.status).toBe(200);
    expect(api.requests.slice(requestsBefore).map(({ path }) => path)).toEqual([LIST_PATH]);
    const view = v.parse(ProjectPullsSchema, answer.json);
    expect(view).toMatchObject({
      projectId: world.project,
      name: 'Shop',
      slug: SLUG,
      state: 'ok',
      error: null,
      truncated: false,
    });
    expect(view.pulls.map((row) => [row.number, row.state, row.draft])).toEqual([
      [1, 'open', false],
      [2, 'open', true],
      [3, 'merged', false],
      [4, 'closed', false],
      [5, 'open', false],
    ]);
    expect(rowOf(view, 1)).toMatchObject({
      title: 'Pull request 1',
      updatedAt: '2026-12-09T12:00:00Z',
      endedAt: null,
      headSha: SHA('1'),
      htmlUrl: `https://github.com/${SLUG}/pull/1`,
      verdict: { kind: 'needsChief', headSha: SHA('1'), onOlderHead: false },
      driveCount: 2,
      ruleSync: null,
    });
    expect(rowOf(view, 2)).toMatchObject({ verdict: null, driveCount: 0 });
    expect(rowOf(view, 3)).toMatchObject({
      endedAt: '2026-12-08T09:00:00Z',
      verdict: { kind: 'noProof', onOlderHead: false },
    });
    expect(rowOf(view, 4)).toMatchObject({
      endedAt: '2026-12-07T09:00:00Z',
      verdict: null,
      driveCount: 1,
    });
    expect(rowOf(view, 5)?.verdict).toMatchObject({
      kind: 'needsChief',
      headSha: SHA('c'),
      onOlderHead: true,
    });
  });

  // Bug caught (Medium): a verdict chip on a rule sync (the door check over-matches the rules
  // folder), a fork's branch with the hub's branch name read as the hub's own, an unreadable body
  // dropping the row.
  test('flags a rules-sync pull with its rule names and files URL, and no verdict', async () => {
    const syncBody = [
      '## Summary',
      '',
      'Syncs project rules from the hub into this repository. Changed files:',
      '',
      '- `.claude/rules/testing.md`',
      '- `.claude/rules/git/commits.md`',
      '',
      '## Testing',
    ].join('\n');
    routeList([
      { number: 10, ref: 'hub/rules-sync-1796000000000', sha: SHA('d'), body: syncBody },
      { number: 11, ref: 'hub/rules-sync-1796000000001', sha: SHA('e'), body: 'edited by hand' },
      { number: 12, ref: 'hub/rules-sync-1796000000002', sha: SHA('f'), headRepo: 'mallory/shop' },
      { number: 13, ref: 'hub/rules-sync-1796000000003', sha: SHA('9'), headRepo: null },
    ]);
    await storeVerdict(10, SHA('d'), 'needsChief');
    await storeVerdict(12, SHA('f'), 'noProof');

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

  // Bug caught (High): more than the capped pages read (a project with thousands of pulls costing
  // dozens of GitHub calls per page load), or the cut not reported.
  test('reads at most three pages and says the list was cut', async () => {
    const page = (number: number, next: number | null) => ({
      body: [pullAnswer({ number })],
      headers:
        next === null ? {} : { link: `<${api.url}/repos/${SLUG}/pulls?page=${next}>; rel="next"` },
    });
    api.route('GET', LIST_PATH, page(201, 2));
    api.route('GET', `/repos/${SLUG}/pulls?page=2`, page(202, 3));
    api.route('GET', `/repos/${SLUG}/pulls?page=3`, page(203, 4));
    api.route('GET', `/repos/${SLUG}/pulls?page=4`, page(204, null));
    const requestsBefore = api.requests.length;

    const view = v.parse(ProjectPullsSchema, (await readPulls()).json);

    expect(view.pulls.map((row) => row.number)).toEqual([201, 202, 203]);
    expect(view.truncated).toBe(true);
    expect(api.requests.length - requestsBefore).toBe(3);
  });

  // Bug caught (High): one project's GitHub failure failing the whole page, or an answer that is
  // not a value (a 5xx for the client's fan-out over 13 projects).
  test("answers 200 with the project marked failed and GitHub's words when GitHub fails", async () => {
    api.route('GET', LIST_PATH, { status: 502, body: { message: 'Bad Gateway' } });

    const answer = await readPulls();

    expect(answer.status).toBe(200);
    expect(v.parse(ProjectPullsSchema, answer.json)).toMatchObject({
      projectId: world.project,
      state: 'failed',
      error: 'GitHub refused it: Bad Gateway.',
      pulls: [],
      truncated: false,
    });
  });

  test('a project with no GitHub repository answers noGithub without reading GitHub', async () => {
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

  // Bug caught (High): another user reading a project's pull requests, verdicts and drives.
  test('is not readable by another user, and a missing project is the same 404', async () => {
    routeList([{ number: 1 }]);
    expect((await readPulls(world.project, world.stranger)).status).toBe(404);
    expect((await readPulls(world.project + 100_000)).status).toBe(404);
    expect((await readPulls()).status).toBe(200);
  });
});
