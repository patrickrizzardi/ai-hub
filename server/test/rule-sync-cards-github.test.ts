import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Project from '../database/models/Project';
import Rule from '../database/models/Rules';
import RuleSyncFile from '../database/models/RuleSyncFile';
import RuleSyncProject from '../database/models/RuleSyncProject';
import Task from '../database/models/Task';
import { newWorkspacePath } from '../modules/projects/workspace';
import { repoGit } from '../modules/git/repoGit';
import { fetchProject } from '../modules/worktrees/fetch';
import { repoPath, reposRoot } from '../modules/worktrees/paths';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness } from './harness';
import { withTempDir } from './tempDir';

/*
 * The owner's fix of an unimportable rule file on a project on GitHub (rulesSync/unimportable.ts):
 * the fixed file goes to a `hub/rules-sync-*` branch and pull request through the sync's own publish,
 * never to the default branch, and later passes neither revert it, ask again, nor open a second pull
 * request, before or after the owner merges it. Against git's own HTTP server and a fake GitHub API,
 * as rules-sync-github.test.ts. High tier (data integrity: a fix pushed to the default branch, lost
 * by the next pass, or a rule that disagrees with the file once merged).
 */

const SLUG = 'octo/yinz';
const PULL = 31;
const PATH = '.claude/rules/long.md';
const LONG = `Branch names ${'and more words '.repeat(22)}`.trim();
const BROKEN = `---\nname: long\ndescription: ${LONG}\n---\n\nBody keeps\n`;

let h: Harness;
let host: GitHost;
let api: FakeGithub;
let bare = '';
let owner = 0;
let projectId = 0;
let head = '';
let merged = false;

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url, gitRemote: host.url });
  bare = await host.repo('octo', 'yinz');
  await withTempDir('git-fix-', async (work) => {
    await git(tmpdir(), ['clone', '--quiet', bare, work]);
    await mkdir(dirname(join(work, PATH)), { recursive: true });
    await writeFile(join(work, PATH), BROKEN);
    await git(work, ['add', PATH]);
    await git(work, [
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@example.com',
      'commit',
      '--quiet',
      '-m',
      'rule',
    ]);
    await git(work, ['push', '--quiet', 'origin', 'main']);
  });
  owner = await h.newUser();
  await h.newGitToken(owner);
  const project = await Project.create({
    userId: owner,
    name: 'Yinz',
    githubUrl: `https://github.com/${SLUG}`,
    workspacePath: newWorkspacePath(),
    hubCheckout: true,
  });
  projectId = project.id;
  await mkdir(reposRoot(), { recursive: true });
  await repoGit.ensureRepo(repoPath(projectId));
  api.route('POST', `/repos/${SLUG}/pulls`, (body) => {
    head = (body as { head: string }).head;
    return {
      status: 201,
      body: { number: PULL, html_url: `https://github.com/${SLUG}/pull/${PULL}` },
    };
  });
  api.route('PATCH', `/repos/${SLUG}/pulls/${PULL}`, { body: { number: PULL } });
  api.route('GET', `/repos/${SLUG}/pulls/${PULL}`, () => ({
    body: {
      number: PULL,
      state: merged ? 'closed' : 'open',
      merged,
      head: { ref: head },
      base: { ref: 'main' },
    },
  }));
});

afterAll(async () => {
  await h.stop();
  await host.stop();
  await api.stop();
});

const posts = (): number =>
  api.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/pulls'))
    .length;

describe('the fix of a file on a GitHub project', () => {
  let taskId = 0;

  test('the sync files the card for the over-long description', async () => {
    expect(await fetchProject(owner, projectId)).toBe(true);
    const record = await RuleSyncFile.findOne({ where: { projectId, path: PATH } });
    expect(record?.conflictKind).toBe('unimportable');
    taskId = record?.conflictTaskId ?? 0;
    const card = await h.api(owner, 'GET', `/api/v1/rule-sync/unimportable/${taskId}`);
    expect(card.json.fileUrl).toBe(`https://github.com/${SLUG}/blob/main/${PATH}`);
    expect(posts()).toBe(0);
  });

  // Bug caught: the fix pushed to the default branch, the file not rewritten field-only, the pull
  // request not reported, or the card left open.
  test('the fix opens a pull request with the rewritten file and imports the rule', async () => {
    const answer = await h.api(owner, 'POST', `/api/v1/rule-sync/unimportable/${taskId}/fix`, {
      description: 'Short',
    });
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({
      ruleName: 'long',
      task: { status: 'done' },
      published: {
        kind: 'pullRequest',
        number: PULL,
        url: `https://github.com/${SLUG}/pull/${PULL}`,
      },
    });
    expect(head).toMatch(/^hub\/rules-sync-\d+$/);
    expect(answer.json.published.branch).toBe(head);
    expect(await git(bare, ['show', `${head}:${PATH}`])).toBe(
      '---\nname: long\ndescription: Short\n---\n\nBody keeps',
    );
    expect(await git(bare, ['show', `main:${PATH}`])).toContain(LONG);
    expect(await Rule.count({ where: { projectId, name: 'long', description: 'Short' } })).toBe(1);
  });

  // Bug caught: a later pass (each fetch runs one) that holds the path as unimportable again and
  // reverts the fix on the branch, files a new card, or opens another pull request.
  test('the next passes keep the fix on the same pull request and ask nothing', async () => {
    expect(await fetchProject(owner, projectId)).toBe(true);
    expect(await fetchProject(owner, projectId)).toBe(true);
    expect(posts()).toBe(1);
    expect(await git(bare, ['show', `${head}:${PATH}`])).toContain('description: Short');
    expect(await git(bare, ['rev-list', '--count', `main..${head}`])).toBe('1');
    expect(await Task.count({ where: { projectId, status: 'blocked' } })).toBe(0);
    expect(await Rule.count({ where: { projectId } })).toBe(1);
  });

  // Bug caught: once the owner merges, the hub's rule and the file read as a conflict, or the rule
  // is taken back from the file.
  test('after the owner merges it the path is agreed and nothing is asked', async () => {
    await git(bare, ['update-ref', 'refs/heads/main', head]);
    merged = true;
    expect(await fetchProject(owner, projectId)).toBe(true);
    expect(await fetchProject(owner, projectId)).toBe(true);
    expect(posts()).toBe(1);
    expect(await RuleSyncProject.count({ where: { projectId } })).toBe(0);
    expect(await Task.count({ where: { projectId, status: 'blocked' } })).toBe(0);
    const record = await RuleSyncFile.findOne({ where: { projectId, path: PATH } });
    expect(record).toMatchObject({ conflictKind: null });
    expect(record?.syncedText).toContain('description: Short');
    expect(await Rule.findOne({ where: { projectId, name: 'long' } })).toMatchObject({
      description: 'Short',
    });
  });
});
