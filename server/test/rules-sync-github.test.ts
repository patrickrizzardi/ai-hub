import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness } from './harness';
import { pathsListedIn } from '../modules/rulesSync/syncPullRequest';
import { tempDirs } from './tempDir';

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
const temp = tempDirs();

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url, gitRemote: host.url });
});

afterAll(async () => {
  await h.stop();
  await host.stop();
  await api.stop();
  await temp.removeAll();
});

// Sequential steps of one project's story, one test each so every step keeps to the per-test limit.
interface World {
  bare: string;
  user: number;
  projectId: number;
  ruleId: number;
  fetch: () => Promise<boolean>;
  models: {
    RuleSyncFile: typeof import('../database/models/RuleSyncFile').default;
    RuleSyncProject: typeof import('../database/models/RuleSyncProject').default;
  };
  settle: () => Promise<void>;
}

let world: World;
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

const headOf = (number: number): string => pulls.get(number)?.head ?? '';

const posts = (): number =>
  api.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/pulls'))
    .length;

// The sync runs in the background and logs a failure instead of throwing: any such log fails the test.
let spies: Array<{ mock: { calls: Array<Array<unknown>> }; mockRestore: () => void }> = [];
const syncFailures = (): Array<string> =>
  spies
    .flatMap((spy) => spy.mock.calls.map((call) => String(call[0])))
    .filter((line) => line.startsWith('Rules sync'));

const saveRule = async (content: string): Promise<void> => {
  const answer = await h.api(world.user, 'PUT', `/api/v1/rules/${world.ruleId}`, {
    name: 'Be Kind',
    description: 'D',
    content,
    trigger: { by: 'ALWAYS' },
    roleIds: [],
    projectId: world.projectId,
  });
  expect(answer.status).toBe(200);
  await world.settle();
};

describe('a project on GitHub', () => {
  beforeAll(async () => {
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
    api.route('POST', `/repos/${SLUG}/pulls`, (body) => {
      const number = FIRST_PULL + pulls.size;
      pulls.set(number, { head: (body as { head: string }).head, merged: false });
      routePull(number);
      return {
        status: 201,
        body: { number, html_url: `https://github.com/${SLUG}/pull/${number}` },
      };
    });
    spies = [spyOn(console, 'warn'), spyOn(console, 'error')];
    world = {
      bare,
      user,
      projectId: project.id,
      ruleId: 0,
      fetch: async () => fetchProject(user, project.id),
      models: { RuleSyncFile, RuleSyncProject },
      settle: async () => withProjectLock(project.id, async () => undefined),
    };
  });

  afterAll(() => {
    for (const spy of spies) spy.mockRestore();
  });

  // Bug caught: a save pushed to the default branch, a pull request not opened into the default
  // branch with the documented title, one that is not read back as open.
  test('the first save opens a pull request from a hub branch and leaves the default branch alone', async () => {
    const made = await h.api(world.user, 'POST', '/api/v1/rules', {
      name: 'Be Kind',
      description: 'D',
      content: 'one',
      trigger: { by: 'ALWAYS' },
      projectId: world.projectId,
    });
    expect(made.status).toBe(201);
    world.ruleId = made.json.id;
    await world.settle();
    expect(syncFailures()).toEqual([]);
    expect(posts()).toBe(1);
    const opened = api.requests.find((request) => request.method === 'POST');
    expect(opened?.body).toMatchObject({
      title: '[main] chore(rules): sync project rules from the hub',
      base: 'main',
    });
    const head = headOf(FIRST_PULL);
    expect(head).toMatch(/^hub\/rules-sync-\d+$/);
    expect(await git(world.bare, ['ls-tree', '-r', '--name-only', 'main'])).toBe('README.md');
    expect(await git(world.bare, ['show', `${head}:.claude/rules/be-kind.md`])).toBe(
      '---\nname: Be Kind\ndescription: D\n---\n\none',
    );
    expect((await world.models.RuleSyncProject.findByPk(world.projectId))?.prNumber).toBe(
      FIRST_PULL,
    );
    // Bug caught: the sync commit carried the owner's private email, which GitHub refuses (GH007).
    expect(await git(world.bare, ['log', '-1', '--format=%ae|%ce', head])).toBe(
      'hub@noreply.ai-hub.invalid|hub@noreply.ai-hub.invalid',
    );
  });

  // Bug caught: one pull request per save (exit test: several saves land in one open pull request).
  test('a second save adds a commit to the same branch and pull request', async () => {
    const head = headOf(FIRST_PULL);
    await saveRule('two');
    expect(syncFailures()).toEqual([]);
    expect(posts()).toBe(1);
    expect(await git(world.bare, ['rev-list', '--count', `main..${head}`])).toBe('2');
    expect(await git(world.bare, ['show', `${head}:.claude/rules/be-kind.md`])).toContain('two');
    expect(api.requests.some((request) => request.method === 'PATCH')).toBe(true);
    expect((await world.models.RuleSyncProject.findByPk(world.projectId))?.prNumber).toBe(
      FIRST_PULL,
    );
  });

  // Bug caught: the pull request body listed every file the default branch gained since the sync
  // branch was cut (a two-dot diff against the moved tip), not the files the pull request changes.
  test('the body lists only the synced files after the default branch gains unrelated commits', async () => {
    const clone = await temp.make('rules-sync-unrelated-');
    await git(clone, ['clone', '--quiet', world.bare, 'work']);
    await writeFile(join(clone, 'work', 'unrelated.ts'), 'export {};\n');
    await git(join(clone, 'work'), ['add', 'unrelated.ts']);
    await git(join(clone, 'work'), ['commit', '--quiet', '-m', 'feat: unrelated']);
    await git(join(clone, 'work'), ['push', '--quiet', 'origin', 'HEAD:main']);
    expect(await world.fetch()).toBe(true);
    await saveRule('two again');
    expect(syncFailures()).toEqual([]);
    const patches = api.requests.filter((request) => request.method === 'PATCH');
    const lastBody = (patches.at(-1)?.body as { body: string }).body;
    expect(pathsListedIn(lastBody)).toEqual(['.claude/rules/be-kind.md']);
  });

  // Bug caught: a merged pull request sent again, or its content reverted by the import.
  test('a merged pull request is taken in and not sent again', async () => {
    await git(world.bare, ['update-ref', 'refs/heads/main', headOf(FIRST_PULL)]);
    const first = pulls.get(FIRST_PULL);
    if (first === undefined) throw new Error('the first pull request was never opened');
    first.merged = true;
    expect(await world.fetch()).toBe(true);
    expect(posts()).toBe(1);
    expect(
      await world.models.RuleSyncProject.count({ where: { projectId: world.projectId } }),
    ).toBe(0);
    const record = await world.models.RuleSyncFile.findOne({
      where: { projectId: world.projectId },
    });
    expect(record?.syncedText).toContain('two');
    expect(await world.fetch()).toBe(true);
    expect(posts()).toBe(1);
    expect(syncFailures()).toEqual([]);
  });

  // Bug caught: the save after a merge added to the merged branch, or opened no pull request.
  test('the next save after the merge starts a new branch and pull request', async () => {
    await saveRule('three');
    expect(syncFailures()).toEqual([]);
    expect(posts()).toBe(2);
    const second = pulls.get(FIRST_PULL + 1);
    expect(second?.head).toMatch(/^hub\/rules-sync-\d+$/);
    expect(second?.head).not.toBe(headOf(FIRST_PULL));
    expect(await git(world.bare, ['show', `${second?.head}:.claude/rules/be-kind.md`])).toContain(
      'three',
    );
    expect((await world.models.RuleSyncProject.findByPk(world.projectId))?.prNumber).toBe(
      FIRST_PULL + 1,
    );
    expect(await git(world.bare, ['show', 'main:.claude/rules/be-kind.md'])).toContain('two');
  });

  // Bug caught: a push GitHub rejects only reached the log; or filed a card on every pass (each
  // fetch runs one).
  test('a rejected push files one owner card across two passes', async () => {
    const hook = `${world.bare}/hooks/pre-receive`;
    await writeFile(hook, '#!/bin/sh\necho "GH007 email privacy" >&2\nexit 1\n');
    await chmod(hook, 0o755);
    const { default: Task } = await import('../database/models/Task');
    const title = 'Rules sync cannot publish project rules';
    await saveRule('four');
    await world.fetch();
    const cards = await Task.findAll({ where: { projectId: world.projectId, title } });
    expect(cards.map((card) => [card.status, card.blockedBy, card.assignedAgentId])).toEqual([
      ['blocked', 'owner', null],
    ]);
  });
});
