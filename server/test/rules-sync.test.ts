import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The rules sync of a project with no GitHub repository (rulesSync/), on a real hub repository:
 * the owner's save is the approval, so the hub commits straight onto the default branch.
 * High tier (data integrity: a sync that reverts a side, loops, or deletes a rule it should not).
 */

// These tests commit to a real hub repository several times (git runs per commit); alone the slowest
// takes about 2.3 s, over the suite's 2.5 s limit once the parallel run loads the machine.
const SLOW_GIT_TEST_MS = 10_000;

let h: Harness;
let user = 0;

beforeAll(async () => {
  h = await startHarness();
  user = await h.newUser();
});

afterAll(async () => {
  await h.stop();
});

const modules = async () => {
  const { repoGit } = await import('../modules/git/repoGit');
  const { repoPath } = await import('../modules/worktrees/paths');
  const { repoProjectOf } = await import('../modules/worktrees/project');
  const { refreshShared } = await import('../modules/worktrees/shared');
  const { withProjectLock } = await import('../modules/worktrees/lock');
  const { readRuleFiles } = await import('../modules/rulesSync/repoFiles');
  const { default: Rule } = await import('../database/models/Rules');
  const { default: Task } = await import('../database/models/Task');
  const { default: RuleSyncFile } = await import('../database/models/RuleSyncFile');
  return {
    repoGit,
    repoPath,
    repoProjectOf,
    refreshShared,
    withProjectLock,
    readRuleFiles,
    Rule,
    RuleSyncFile,
    Task,
  };
};

describe('a project with no GitHub repository', () => {
  // Bug caught: files with no frontmatter (this repo's own running-checks.md, copied to fixtures/)
  // imported as rules, then read as changed and sent back as a commit (a rewrite of every file), or
  // imported with the wrong trigger; a file with frontmatter whose `---` block stays in the text
  // agents read.
  test(
    'imports files with and without frontmatter, strips it from the content and makes no commit',
    async () => {
      const m = await modules();
      const project = await h.newHubProject(user, 'Import');
      const repo = m.repoPath(project.id);
      const realFile = await Bun.file(
        join(import.meta.dir, 'fixtures', 'running-checks.md'),
      ).text();
      await commitToBranch(repo, 'main', {
        '.claude/rules/running-checks.md': realFile,
        '.claude/rules/transport-and-state.md': '## Transport and state updates\n\n- rest\n',
        '.claude/rules/with-frontmatter.md':
          '---\nname: With Frontmatter\ndescription: Has a header\npaths:\n  - src/**/*.ts\n---\n\nThe body.\n',
      });
      const before = await m.repoGit.tipOf(repo, 'refs/heads/main');
      const row = await m.repoProjectOf(user, project.id);
      await m.withProjectLock(project.id, async () => m.refreshShared(row));
      const rules = await m.Rule.findAll({
        where: { userId: user, projectId: project.id },
        order: [['name', 'ASC']],
      });
      expect(rules.map((rule) => [rule.name, rule.description, rule.trigger])).toEqual([
        ['running-checks', 'Running checks and tests', { by: 'ALWAYS' }],
        ['transport-and-state', 'Transport and state updates', { by: 'ALWAYS' }],
        ['With Frontmatter', 'Has a header', { by: 'GLOB', globs: ['src/**/*.ts'] }],
      ]);
      expect(rules[0]?.content).toBe(realFile.trim());
      expect(rules[2]?.content).toBe('The body.');
      await m.withProjectLock(project.id, async () => m.refreshShared(row));
      expect(await m.repoGit.tipOf(repo, 'refs/heads/main')).toBe(before);
    },
    SLOW_GIT_TEST_MS,
  );

  // Bug caught: a hub save that never reaches the repository, a second save read as a conflict
  // because the sync's memory did not move with its own commit, a rename that moves the file, and a
  // delete that leaves the file.
  test(
    'a rule save is committed to the default branch; edits, renames and deletes follow',
    async () => {
      const m = await modules();
      const project = await h.newHubProject(user, 'Export');
      const repo = m.repoPath(project.id);
      const created = await h.api(user, 'POST', '/api/v1/rules', {
        name: 'Be Kind',
        description: 'Applies when writing text',
        content: 'Be kind.',
        trigger: { by: 'GLOB', globs: ['src/**/*.ts'] },
        projectId: project.id,
      });
      expect(created.status).toBe(201);
      const settle = async (): Promise<Map<string, unknown>> => {
        await m.withProjectLock(project.id, async () => undefined);
        const tip = (await m.repoGit.tipOf(repo, 'refs/heads/main')) ?? '';
        return m.readRuleFiles(repo, tip);
      };
      expect((await settle()).get('.claude/rules/be-kind.md')).toEqual({
        text: '---\nname: Be Kind\ndescription: Applies when writing text\npaths:\n  - src/**/*.ts\n---\n\nBe kind.\n',
      });
      const id = created.json.id as number;
      const edited = await h.api(user, 'PUT', `/api/v1/rules/${id}`, {
        name: 'Be Very Kind',
        description: 'Applies when writing text',
        content: 'Be very kind.',
        trigger: { by: 'ALWAYS' },
        roleIds: [],
        projectId: project.id,
      });
      expect(edited.status).toBe(200);
      expect(await settle()).toEqual(
        new Map([
          [
            '.claude/rules/be-kind.md',
            {
              text: '---\nname: Be Very Kind\ndescription: Applies when writing text\n---\n\nBe very kind.\n',
            },
          ],
        ]),
      );
      const cards = await m.Task.count({ where: { userId: user, projectId: project.id } });
      expect(cards).toBe(0);
      expect((await h.api(user, 'DELETE', `/api/v1/rules/${id}`)).status).toBe(204);
      expect((await settle()).size).toBe(0);
    },
    SLOW_GIT_TEST_MS,
  );

  // A project whose rule `name` was changed in the repository and then in both places, so the next pass
  // has filed the conflict card. The hub says 'from the hub', the repository 'from the repository'.
  const conflictOn = async (name: 'Shared' | 'Declined') => {
    const m = await modules();
    const project = await h.newHubProject(user, name);
    const repo = m.repoPath(project.id);
    const made = await h.api(user, 'POST', '/api/v1/rules', {
      name,
      description: 'D',
      content: 'one',
      trigger: { by: 'ALWAYS' },
      projectId: project.id,
    });
    const id = made.json.id as number;
    await m.withProjectLock(project.id, async () => undefined);
    const row = await m.repoProjectOf(user, project.id);
    const refresh = async (): Promise<void> =>
      m.withProjectLock(project.id, async () => m.refreshShared(row));
    // repository edit only
    await commitToBranch(repo, 'main', {
      [`.claude/rules/${name.toLowerCase()}.md`]: `---\nname: ${name}\ndescription: D\n---\n\ntwo\n`,
    });
    await refresh();
    expect((await m.Rule.findByPk(id))?.content).toBe('two');
    // both sides edit
    await commitToBranch(repo, 'main', {
      [`.claude/rules/${name.toLowerCase()}.md`]: `---\nname: ${name}\ndescription: D\n---\n\nfrom the repository\n`,
    });
    await h.api(user, 'PUT', `/api/v1/rules/${id}`, {
      name,
      description: 'D',
      content: 'from the hub',
      trigger: { by: 'ALWAYS' },
      roleIds: [],
      projectId: project.id,
    });
    await refresh();
    const card = await m.Task.findOne({ where: { userId: user, projectId: project.id } });
    return { m, project, repo, id, refresh, card };
  };

  // Bug caught: an edit made in the repository that is overwritten by the next hub export, a
  // repository deletion that leaves the hub rule, and a both-sides change that is resolved silently
  // instead of asking the owner (or filed where the Inbox cannot see it); and the owner's approval
  // not being honored.
  test(
    'repository edits and deletions are imported; a change on both sides asks the owner',
    async () => {
      const { m, project, repo, id, refresh, card } = await conflictOn('Shared');
      expect(card).toMatchObject({
        title: 'Rule sync conflict: Shared',
        status: 'blocked',
        blockedBy: 'patrick',
      });
      expect(card?.notes).toContain('from the hub');
      expect(card?.notes).toContain('from the repository');
      const waiting = await h.api(user, 'GET', '/api/v1/board/waiting');
      expect(waiting.status).toBe(200);
      const waitingIds: Array<number | undefined> = (waiting.json as Array<{ id: number }>).map(
        (task) => task.id,
      );
      expect(waitingIds).toContain(card?.id);
      // nothing was decided for the owner
      expect((await m.Rule.findByPk(id))?.content).toBe('from the hub');
      await refresh();
      expect(await m.Task.count({ where: { userId: user, projectId: project.id } })).toBe(1);
      // the owner approves: the hub's version is sent
      const moved = await h.api(user, 'POST', `/api/v1/tasks/${card?.id}/move`, {
        version: card?.version,
        to: 'inProgress',
        decision: 'approved',
      });
      expect(moved.status).toBe(200);
      await refresh();
      const tip = (await m.repoGit.tipOf(repo, 'refs/heads/main')) ?? '';
      expect((await m.readRuleFiles(repo, tip)).get('.claude/rules/shared.md')).toEqual({
        text: '---\nname: Shared\ndescription: D\n---\n\nfrom the hub\n',
      });
      expect((await m.Task.findByPk(card?.id ?? 0))?.status).toBe('done');
      // the repository deletes the file: the hub's rule goes
      const parent = (await m.repoGit.tipOf(repo, 'refs/heads/main')) ?? '';
      const removal = await m.repoGit.commitChanges(repo, {
        parent,
        changes: [{ path: '.claude/rules/shared.md', text: null }],
        by: { name: 'Someone', email: 'someone@example.com' },
        message: 'remove the rule',
      });
      expect(await m.repoGit.advanceBranch(repo, 'main', removal, parent)).toBe(true);
      await refresh();
      expect(await m.Rule.findByPk(id)).toBeNull();
      await refresh();
      expect(await m.RuleSyncFile.count({ where: { projectId: project.id } })).toBe(0);
    },
    SLOW_GIT_TEST_MS,
  );

  // Bug caught: Reject treated like Approve (the hub's version sent over the repository's), or the
  // repository's version taken but a commit made anyway, or the card left open after the answer.
  test(
    'the owner rejecting a conflict takes the repository version into the hub',
    async () => {
      const { m, project, repo, id, refresh, card } = await conflictOn('Declined');
      const tipBefore = await m.repoGit.tipOf(repo, 'refs/heads/main');
      const moved = await h.api(user, 'POST', `/api/v1/tasks/${card?.id}/move`, {
        version: card?.version,
        to: 'inProgress',
        decision: 'rejected',
        reason: 'the repository is right',
      });
      expect(moved.status).toBe(200);
      await refresh();
      expect((await m.Rule.findByPk(id))?.content).toBe('from the repository');
      expect(await m.repoGit.tipOf(repo, 'refs/heads/main')).toBe(tipBefore);
      expect((await m.Task.findByPk(card?.id ?? 0))?.status).toBe('done');
      await refresh();
      expect(await m.Task.count({ where: { userId: user, projectId: project.id } })).toBe(1);
    },
    SLOW_GIT_TEST_MS,
  );

  // Bug caught: a RELEVANCE rule saved in the hub written without its `trigger: relevance` header
  // (so it reads back as ALWAYS and reaches every session), or with a `paths:` it must not have.
  test('a RELEVANCE rule is written with the trigger header and its description', async () => {
    const m = await modules();
    const project = await h.newHubProject(user, 'Relevance');
    const repo = m.repoPath(project.id);
    const created = await h.api(user, 'POST', '/api/v1/rules', {
      name: 'Pick Me',
      description: 'Applies when choosing',
      content: 'Choose well.',
      trigger: { by: 'RELEVANCE' },
      projectId: project.id,
    });
    expect(created.status).toBe(201);
    await m.withProjectLock(project.id, async () => undefined);
    const tip = (await m.repoGit.tipOf(repo, 'refs/heads/main')) ?? '';
    expect((await m.readRuleFiles(repo, tip)).get('.claude/rules/pick-me.md')).toEqual({
      text: '---\nname: Pick Me\ndescription: Applies when choosing\ntrigger: relevance\n---\n\nChoose well.\n',
    });
  });
});
