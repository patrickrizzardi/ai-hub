import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness } from './harness';

/*
 * The rules sync of a project on GitHub (rulesSync/publish.ts), against git's own smart HTTP server
 * and a fake GitHub REST API: hub changes go to one branch and one pull request, never to the
 * default branch, and a merged pull request is not sent again. High tier (data integrity: a second
 * pull request per save, a push to the default branch, or a merged change reverted by the next pass).
 */

const SLUG = 'octo/rules';
const FIRST_PULL = 7;

let h: Harness;
let host: GitHost;
let api: FakeGithub;

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url, gitRemote: host.url });
});

afterAll(async () => {
  await h.stop();
  await host.stop();
  await api.stop();
});

describe('a project on GitHub', () => {
  // Bug caught: a save pushed to the default branch, one pull request per save, a merged pull
  // request sent again (or its content reverted by the import), a pull request not opened into the
  // default branch with the documented title.
  test('saves collect in one pull request; a merged one is taken in and not sent again', async () => {
    const { default: Project } = await import('../database/models/Project');
    const { default: RuleSyncFile } = await import('../database/models/RuleSyncFile');
    const { default: RuleSyncProject } = await import('../database/models/RuleSyncProject');
    const { newWorkspacePath } = await import('../modules/projects/workspace');
    const { fetchProject } = await import('../modules/worktrees/fetch');
    const { withProjectLock } = await import('../modules/worktrees/lock');
    const { repoGit } = await import('../modules/git/repoGit');
    const { repoPath, reposRoot } = await import('../modules/worktrees/paths');

    const bare = await host.repo('octo', 'rules');
    const user = await h.newUser();
    await h.newGitToken(user);
    const project = await Project.create({
      userId: user,
      name: 'Rules',
      githubUrl: `https://github.com/${SLUG}`,
      workspacePath: newWorkspacePath(),
      hubCheckout: true,
    });
    await mkdir(reposRoot(), { recursive: true });
    await repoGit.ensureRepo(repoPath(project.id));
    expect(await fetchProject(user, project.id)).toBe(true);

    // each pull request the hub opens gets its own number, branch and state, as on GitHub
    const pulls = new Map<number, { head: string; merged: boolean }>();
    const routePull = (number: number): void => {
      api.route('PATCH', `/repos/${SLUG}/pulls/${number}`, { body: { number } });
      api.route('GET', `/repos/${SLUG}/pulls/${number}`, () => {
        const pull = pulls.get(number);
        return {
          body: {
            number,
            state: pull?.merged === true ? 'closed' : 'open',
            merged: pull?.merged === true,
            head: { ref: pull?.head ?? '' },
            base: { ref: 'main' },
          },
        };
      });
    };
    api.route('POST', `/repos/${SLUG}/pulls`, (body) => {
      const number = FIRST_PULL + pulls.size;
      pulls.set(number, { head: (body as { head: string }).head, merged: false });
      routePull(number);
      return {
        status: 201,
        body: { number, html_url: `https://github.com/${SLUG}/pull/${number}` },
      };
    });
    const headOf = (number: number): string => pulls.get(number)?.head ?? '';
    // the sync runs in the background and logs a failure instead of throwing: any such log fails the test
    const logs = [spyOn(console, 'warn'), spyOn(console, 'error')];
    const syncFailures = (): Array<string> =>
      logs
        .flatMap((spy) => spy.mock.calls.map((call) => String(call[0])))
        .filter((line) => line.startsWith('Rules sync'));
    const settle = async (): Promise<void> => withProjectLock(project.id, async () => undefined);
    const posts = (): number =>
      api.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/pulls'))
        .length;

    const made = await h.api(user, 'POST', '/api/v1/rules', {
      name: 'Be Kind',
      description: 'D',
      content: 'one',
      trigger: { by: 'ALWAYS' },
      projectId: project.id,
    });
    expect(made.status).toBe(201);
    await settle();
    expect(posts()).toBe(1);
    expect(syncFailures()).toEqual([]);
    const head = headOf(FIRST_PULL);
    const opened = api.requests.find((request) => request.method === 'POST');
    expect(opened?.body).toMatchObject({
      title: '[main] chore(rules): sync project rules from the hub',
      base: 'main',
    });
    expect(head).toMatch(/^hub\/rules-sync-\d+$/);
    // the default branch is untouched; the branch holds the file
    expect(await git(bare, ['ls-tree', '-r', '--name-only', 'main'])).toBe('README.md');
    expect(await git(bare, ['show', `${head}:.claude/rules/be-kind.md`])).toBe(
      '---\nname: Be Kind\ndescription: D\n---\n\none',
    );

    // a second save lands on the same branch and pull request
    await h.api(user, 'PUT', `/api/v1/rules/${made.json.id}`, {
      name: 'Be Kind',
      description: 'D',
      content: 'two',
      trigger: { by: 'ALWAYS' },
      roleIds: [],
      projectId: project.id,
    });
    await settle();
    expect(posts()).toBe(1);
    expect(await git(bare, ['rev-list', '--count', `main..${head}`])).toBe('2');
    expect(await git(bare, ['show', `${head}:.claude/rules/be-kind.md`])).toContain('two');
    expect(api.requests.some((request) => request.method === 'PATCH')).toBe(true);
    expect(syncFailures()).toEqual([]);
    expect((await RuleSyncProject.findByPk(project.id))?.prNumber).toBe(FIRST_PULL);

    // the owner merges on GitHub: the content is taken in as agreed, and nothing is sent again
    await git(bare, ['update-ref', 'refs/heads/main', head]);
    const first = pulls.get(FIRST_PULL);
    if (first === undefined) throw new Error('the first pull request was never opened');
    first.merged = true;
    expect(await fetchProject(user, project.id)).toBe(true);
    expect(posts()).toBe(1);
    expect(await RuleSyncProject.count({ where: { projectId: project.id } })).toBe(0);
    const record = await RuleSyncFile.findOne({ where: { projectId: project.id } });
    expect(record?.syncedText).toContain('two');
    expect(await fetchProject(user, project.id)).toBe(true);
    expect(posts()).toBe(1);

    // the next save starts a new branch and pull request
    await h.api(user, 'PUT', `/api/v1/rules/${made.json.id}`, {
      name: 'Be Kind',
      description: 'D',
      content: 'three',
      trigger: { by: 'ALWAYS' },
      roleIds: [],
      projectId: project.id,
    });
    await settle();
    expect(posts()).toBe(2);
    expect(syncFailures()).toEqual([]);
    const second = pulls.get(FIRST_PULL + 1);
    expect(second?.head).toMatch(/^hub\/rules-sync-\d+$/);
    expect(second?.head).not.toBe(head);
    expect(await git(bare, ['show', `${second?.head}:.claude/rules/be-kind.md`])).toContain(
      'three',
    );
    expect((await RuleSyncProject.findByPk(project.id))?.prNumber).toBe(FIRST_PULL + 1);
    expect(await git(bare, ['show', 'main:.claude/rules/be-kind.md'])).toContain('two');
  });
});
