import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The rules sync of a project with no GitHub repository (rulesSync/), on a real hub repository: its
 * changes go to a branch of the hub repository and a request to merge it, the one any merge into the
 * base branch is. With the project's merge switch off the merge runs at once; with it on the request
 * waits in the owner's Inbox and nothing lands until the owner approves.
 * High tier (data integrity: a sync that reverts a side, loops, or deletes a rule it should not, or
 * lands on the default branch without the owner's approval).
 */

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
  const { default: RuleSyncProject } = await import('../database/models/RuleSyncProject');
  const { default: LibraryChange } = await import('../database/models/LibraryChange');
  const { default: Project } = await import('../database/models/Project');
  return {
    repoGit,
    repoPath,
    repoProjectOf,
    refreshShared,
    withProjectLock,
    readRuleFiles,
    Rule,
    RuleSyncFile,
    RuleSyncProject,
    LibraryChange,
    Project,
    Task,
  };
};

// Sets the project's switch for merges (shared/validation/Project.ts gitApprovals.merge): on is
// 'always', off is 'never'.
const setMergeSwitch = async (projectId: number, on: boolean): Promise<void> => {
  const m = await modules();
  const row = await m.Project.findByPk(projectId);
  await row?.update({ gitApprovals: { ...row.gitApprovals, merge: on ? 'always' : 'never' } });
};

// Each describe below is one project's story told in steps, one test each, so no step goes near the
// suite's per-test limit (a project's git work is sequential and adds up). A step builds on the one
// before it, as the steps of rules-sync-github.test.ts do.

// the file a rule of this name is given: its name in lower case, words joined by dashes
const ruleFilePath = (name: string): string =>
  `.claude/rules/${name.toLowerCase().replaceAll(' ', '-')}.md`;
const ruleFileText = (name: string, content: string): string =>
  `---\nname: ${name}\ndescription: D\n---\n\n${content}\n`;

const someone = { name: 'Someone', email: 'someone@example.com' };

describe('a project with no GitHub repository: files in the repository', () => {
  let project = { id: 0 };
  let repo = '';
  let before: string | null = null;
  let refresh: () => Promise<void> = async () => undefined;

  // Bug caught: files with no frontmatter (this repo's own running-checks.md, copied to fixtures/)
  // imported as rules with the wrong trigger, or a file with frontmatter whose `---` block stays in
  // the text agents read.
  test('imports files with and without frontmatter and strips the frontmatter from the content', async () => {
    const m = await modules();
    project = await h.newHubProject(user, 'Import');
    await setMergeSwitch(project.id, false);
    repo = m.repoPath(project.id);
    const realFileText = await Bun.file(
      join(import.meta.dir, 'fixtures', 'running-checks.md'),
    ).text();
    await commitToBranch(repo, 'main', {
      '.claude/rules/running-checks.md': realFileText,
      '.claude/rules/transport-and-state.md': '## Transport and state updates\n\n- rest\n',
      '.claude/rules/with-frontmatter.md':
        '---\nname: With Frontmatter\ndescription: Has a header\npaths:\n  - src/**/*.ts\n---\n\nThe body.\n',
    });
    before = await m.repoGit.tipOf(repo, 'refs/heads/main');
    const row = await m.repoProjectOf(user, project.id);
    refresh = async () => m.withProjectLock(project.id, async () => m.refreshShared(row));
    await refresh();
    const rules = await m.Rule.findAll({
      where: { userId: user, projectId: project.id },
      order: [['name', 'ASC']],
    });
    expect(rules.map((rule) => [rule.name, rule.description, rule.trigger])).toEqual([
      ['running-checks', 'Running checks and tests', { by: 'ALWAYS' }],
      ['transport-and-state', 'Transport and state updates', { by: 'ALWAYS' }],
      ['With Frontmatter', 'Has a header', { by: 'GLOB', globs: ['src/**/*.ts'] }],
    ]);
    expect(rules[0]?.content).toBe(realFileText.trim());
    expect(rules[2]?.content).toBe('The body.');
  });

  // Bug caught: imported files read as changed and sent back as a commit (a rewrite of every file).
  test('a second pass over the imported files makes no commit', async () => {
    const m = await modules();
    await refresh();
    expect(await m.repoGit.tipOf(repo, 'refs/heads/main')).toBe(before);
  });
});

describe('a project with no GitHub repository: saving a rule in the hub', () => {
  let projectId = 0;
  let repo = '';
  let ruleId = 0;

  const settle = async (): Promise<Map<string, unknown>> => {
    const m = await modules();
    await m.withProjectLock(projectId, async () => undefined);
    const tip = (await m.repoGit.tipOf(repo, 'refs/heads/main')) ?? '';
    return m.readRuleFiles(repo, tip);
  };

  // Bug caught: a hub save that never reaches the repository, a glob rule written without its
  // `paths:` header, a merge with the switch off that waits for the owner anyway or leaves the sync
  // branch behind, or one that does not record the content as synced.
  test('a rule save is merged at once with its glob frontmatter, asking nobody', async () => {
    const m = await modules();
    const project = await h.newHubProject(user, 'Export');
    await setMergeSwitch(project.id, false);
    projectId = project.id;
    repo = m.repoPath(project.id);
    const created = await h.api(user, 'POST', '/api/v1/rules', {
      name: 'Be Kind',
      description: 'Applies when writing text',
      content: 'Be kind.',
      trigger: { by: 'GLOB', globs: ['src/**/*.ts'] },
      projectId,
    });
    expect(created.status).toBe(201);
    ruleId = created.json.id as number;
    const files = await settle();
    const text =
      '---\nname: Be Kind\ndescription: Applies when writing text\npaths:\n  - src/**/*.ts\n---\n\nBe kind.\n';
    expect(files.get('.claude/rules/be-kind.md')).toEqual({ text });
    expect(await m.LibraryChange.count({ where: { userId: user, kind: 'git' } })).toBe(0);
    expect((await m.repoGit.refsUnder(repo, 'refs/heads/hub/')).size).toBe(0);
    expect(await m.RuleSyncProject.count({ where: { projectId } })).toBe(0);
    const record = await m.RuleSyncFile.findOne({ where: { projectId } });
    expect(record?.syncedText).toBe(text);
  });

  // Bug caught: a second save read as a conflict because the sync's memory did not move with its
  // own commit, or a rename that moves the file.
  test('an edit and a rename rewrite the same file and ask nobody', async () => {
    const m = await modules();
    const edited = await h.api(user, 'PUT', `/api/v1/rules/${ruleId}`, {
      name: 'Be Very Kind',
      description: 'Applies when writing text',
      content: 'Be very kind.',
      trigger: { by: 'ALWAYS' },
      roleIds: [],
      projectId,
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
    expect(await m.Task.count({ where: { userId: user, projectId } })).toBe(0);
  });

  // Bug caught: a delete that leaves the file in the repository.
  test('a delete removes the file', async () => {
    expect((await h.api(user, 'DELETE', `/api/v1/rules/${ruleId}`)).status).toBe(204);
    expect((await settle()).size).toBe(0);
  });

  // Bug caught: a RELEVANCE rule saved in the hub written without its `trigger: relevance` header
  // (so it reads back as ALWAYS and reaches every session), or with a `paths:` it must not have.
  test('a RELEVANCE rule is written with the trigger header and its description', async () => {
    const m = await modules();
    const project = await h.newHubProject(user, 'Relevance');
    await setMergeSwitch(project.id, false);
    projectId = project.id;
    repo = m.repoPath(project.id);
    const created = await h.api(user, 'POST', '/api/v1/rules', {
      name: 'Pick Me',
      description: 'Applies when choosing',
      content: 'Choose well.',
      trigger: { by: 'RELEVANCE' },
      projectId,
    });
    expect(created.status).toBe(201);
    expect((await settle()).get('.claude/rules/pick-me.md')).toEqual({
      text: '---\nname: Pick Me\ndescription: Applies when choosing\ntrigger: relevance\n---\n\nChoose well.\n',
    });
  });
});

// Two rules of one project, 'Shared' (the owner will approve) and 'Declined' (the owner will reject),
// taken through the same changes so one project's setup serves every step.
describe('a project with no GitHub repository: a rule changed on both sides', () => {
  const approved = 'Shared';
  const rejected = 'Declined';
  let projectId = 0;
  let repo = '';
  let refresh: () => Promise<void> = async () => undefined;
  const ruleIds = new Map<string, number>();

  const writeInRepository = async (content: string, ...names: Array<string>): Promise<void> => {
    await commitToBranch(
      repo,
      'main',
      Object.fromEntries(names.map((name) => [ruleFilePath(name), ruleFileText(name, content)])),
    );
  };
  const cardOf = async (name: string) => {
    const m = await modules();
    return m.Task.findOne({
      where: { userId: user, projectId, title: `Rule sync conflict: ${name}` },
    });
  };
  const answer = async (name: string, body: Record<string, unknown>): Promise<void> => {
    const card = await cardOf(name);
    const moved = await h.api(user, 'POST', `/api/v1/tasks/${card?.id}/move`, {
      version: card?.version,
      to: 'inProgress',
      ...body,
    });
    expect(moved.status).toBe(200);
    await refresh();
  };

  // Bug caught: a file added in the repository that never becomes a rule in the hub.
  test('files added in the repository are imported as rules', async () => {
    const m = await modules();
    const project = await h.newHubProject(user, 'Conflicts');
    await setMergeSwitch(project.id, false);
    projectId = project.id;
    repo = m.repoPath(project.id);
    const row = await m.repoProjectOf(user, project.id);
    refresh = async () => m.withProjectLock(project.id, async () => m.refreshShared(row));
    await writeInRepository('one', approved, rejected);
    await refresh();
    for (const name of [approved, rejected]) {
      const rule = await m.Rule.findOne({ where: { userId: user, projectId, name } });
      expect(rule?.content).toBe('one');
      ruleIds.set(name, rule?.id ?? 0);
    }
  });

  // Bug caught: an edit made in the repository that is overwritten by the next hub export, or one
  // that asks the owner when only one side changed.
  test('a repository edit is imported without asking the owner', async () => {
    const m = await modules();
    await writeInRepository('two', approved, rejected);
    await refresh();
    for (const name of [approved, rejected]) {
      expect((await m.Rule.findByPk(ruleIds.get(name) ?? 0))?.content).toBe('two');
    }
    expect(await m.Task.count({ where: { userId: user, projectId } })).toBe(0);
  });

  // Both sides change the rule, one rule at a time: a pass that runs between the two rules would
  // import the other rule's repository edit before the owner's save lands, and it would never
  // conflict.
  // Bug caught: a both-sides change resolved silently instead of asking the owner, or filed where
  // the Inbox cannot see it.
  const conflictOn = async (name: string): Promise<void> => {
    const m = await modules();
    await writeInRepository('from the repository', name);
    const saved = await h.api(user, 'PUT', `/api/v1/rules/${ruleIds.get(name)}`, {
      name,
      description: 'D',
      content: 'from the hub',
      trigger: { by: 'ALWAYS' },
      roleIds: [],
      projectId,
    });
    expect(saved.status).toBe(200);
    await refresh();
    const card = await cardOf(name);
    expect(card).toMatchObject({ status: 'blocked', blockedBy: 'patrick' });
    expect(card?.notes).toContain('from the hub');
    expect(card?.notes).toContain('from the repository');
    const waiting = await h.api(user, 'GET', '/api/v1/board/waiting');
    expect(waiting.status).toBe(200);
    const waitingIds: Array<number | undefined> = (waiting.json as Array<{ id: number }>).map(
      (task) => task.id,
    );
    expect(waitingIds).toContain(card?.id);
    // nothing was decided for the owner
    expect((await m.Rule.findByPk(ruleIds.get(name) ?? 0))?.content).toBe('from the hub');
  };

  test('a change on both sides files a card the owner sees and decides nothing', async () => {
    await conflictOn(approved);
  });

  test('a second rule changed on both sides gets its own card, and a new pass adds none', async () => {
    const m = await modules();
    await conflictOn(rejected);
    await refresh();
    expect(await m.Task.count({ where: { userId: user, projectId } })).toBe(2);
  });

  // Bug caught: the owner's approval not being honored (the repository's version taken, or the
  // card left open).
  test('the owner approving a conflict sends the hub version to the repository', async () => {
    const m = await modules();
    await answer(approved, { decision: 'approved' });
    const tip = (await m.repoGit.tipOf(repo, 'refs/heads/main')) ?? '';
    expect((await m.readRuleFiles(repo, tip)).get(ruleFilePath(approved))).toEqual({
      text: ruleFileText(approved, 'from the hub'),
    });
    expect((await m.Rule.findByPk(ruleIds.get(approved) ?? 0))?.content).toBe('from the hub');
    expect((await cardOf(approved))?.status).toBe('done');
  });

  // Bug caught: Reject treated like Approve (the hub's version sent over the repository's), or the
  // repository's version taken but a commit made anyway, or the card left open after the answer.
  test('the owner rejecting a conflict takes the repository version into the hub', async () => {
    const m = await modules();
    const tipBefore = await m.repoGit.tipOf(repo, 'refs/heads/main');
    await answer(rejected, { decision: 'rejected', reason: 'the repository is right' });
    expect((await m.Rule.findByPk(ruleIds.get(rejected) ?? 0))?.content).toBe(
      'from the repository',
    );
    expect(await m.repoGit.tipOf(repo, 'refs/heads/main')).toBe(tipBefore);
    expect((await cardOf(rejected))?.status).toBe('done');
    await refresh();
    expect(await m.Task.count({ where: { userId: user, projectId } })).toBe(2);
  });

  // Bug caught: a repository deletion that leaves the hub rule, or a sync record kept for a file that
  // is gone.
  test('files the repository deletes take their rules and records with them', async () => {
    const m = await modules();
    const parent = (await m.repoGit.tipOf(repo, 'refs/heads/main')) ?? '';
    const removal = await m.repoGit.commitChanges(repo, {
      parent,
      changes: [
        { path: ruleFilePath(approved), text: null },
        { path: ruleFilePath(rejected), text: null },
      ],
      by: someone,
      message: 'remove the rules',
    });
    expect(await m.repoGit.advanceBranch(repo, 'main', removal, parent)).toBe(true);
    await refresh();
    for (const name of [approved, rejected]) {
      expect(await m.Rule.findByPk(ruleIds.get(name) ?? 0)).toBeNull();
    }
    await refresh();
    expect(await m.RuleSyncFile.count({ where: { projectId } })).toBe(0);
  });
});

// One project with the merge switch on (a new project's default), taken through the owner's Inbox:
// the request is the one a git_merge files, so nothing lands on the default branch until it is approved.
describe('a project with no GitHub repository: the merge switch on', () => {
  let projectId = 0;
  let repo = '';
  let refresh: () => Promise<void> = async () => undefined;
  let firstBranch = '';
  let firstRequest = 0;
  const saved = new Map<string, string>();

  const settle = async (): Promise<void> => {
    const m = await modules();
    await m.withProjectLock(projectId, async () => undefined);
  };
  const saveRule = async (name: string): Promise<void> => {
    const created = await h.api(user, 'POST', '/api/v1/rules', {
      name,
      description: 'D',
      content: `${name} text`,
      trigger: { by: 'ALWAYS' },
      projectId,
    });
    expect(created.status).toBe(201);
    saved.set(name, ruleFileText(name, `${name} text`));
    await settle();
  };
  const requests = async (status?: string) => {
    const m = await modules();
    return (await m.LibraryChange.findAll({ where: { userId: user, kind: 'git' } })).filter(
      (change) => status === undefined || change.status === status,
    );
  };
  const mainFiles = async () => {
    const m = await modules();
    return m.readRuleFiles(repo, (await m.repoGit.tipOf(repo, 'refs/heads/main')) ?? '');
  };
  const syncedOf = async (name: string): Promise<string | null | undefined> => {
    const m = await modules();
    return (await m.RuleSyncFile.findOne({ where: { projectId, path: ruleFilePath(name) } }))
      ?.syncedText;
  };

  // Bug caught: a sync that lands on the default branch without the owner, files no request, or
  // moves the synced text before the default branch has the content (the next import would then
  // take the old file back into the hub).
  test('a save files one merge request and leaves the default branch and synced text alone', async () => {
    const m = await modules();
    const project = await h.newHubProject(user, 'Asked');
    projectId = project.id;
    repo = m.repoPath(project.id);
    const row = await m.repoProjectOf(user, project.id);
    refresh = async () => m.withProjectLock(project.id, async () => m.refreshShared(row));
    const mainBefore = await m.repoGit.tipOf(repo, 'refs/heads/main');
    await saveRule('Asked One');
    expect(await m.repoGit.tipOf(repo, 'refs/heads/main')).toBe(mainBefore);
    expect((await mainFiles()).size).toBe(0);
    const pending = await requests('pending');
    expect(pending).toHaveLength(1);
    const [request] = pending;
    expect(request).toMatchObject({ proposerAgentId: null, proposerSessionId: null });
    const asked = request?.proposed as { action: string; branch: string; worktreeId: unknown };
    expect(asked.action).toBe('localMerge');
    expect(asked.worktreeId).toBeNull();
    firstBranch = asked.branch;
    firstRequest = request?.id ?? 0;
    expect(firstBranch).toMatch(/^hub\/rules-sync-\d+$/);
    expect((await m.RuleSyncProject.findByPk(projectId))?.branch).toBe(firstBranch);
    const onBranch = await m.repoGit.tipOf(repo, `refs/heads/${firstBranch}`);
    expect((await m.readRuleFiles(repo, onBranch ?? '')).get(ruleFilePath('Asked One'))).toEqual({
      text: saved.get('Asked One') ?? '',
    });
    expect(await syncedOf('Asked One')).toBeNull();
  });

  // Bug caught: one request filed per save (the owner asked about every keystroke of a rule), or a
  // second branch for the second save.
  test('a second save adds to the same branch and replaces the one request', async () => {
    const m = await modules();
    const mainBefore = await m.repoGit.tipOf(repo, 'refs/heads/main');
    await saveRule('Asked Two');
    expect(await m.repoGit.tipOf(repo, 'refs/heads/main')).toBe(mainBefore);
    const pending = await requests('pending');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.id).not.toBe(firstRequest);
    expect((pending[0]?.proposed as { branch: string }).branch).toBe(firstBranch);
    expect((await requests('replaced')).map((change) => change.id)).toEqual([firstRequest]);
    expect((await m.repoGit.refsUnder(repo, 'refs/heads/hub/')).size).toBe(1);
    const files = await m.readRuleFiles(
      repo,
      (await m.repoGit.tipOf(repo, `refs/heads/${firstBranch}`)) ?? '',
    );
    expect([...files.keys()].toSorted()).toEqual(
      ['Asked One', 'Asked Two'].map(ruleFilePath).toSorted(),
    );
    // a pass with nothing new files nothing
    await refresh();
    expect(await requests('pending')).toHaveLength(1);
    expect(await requests()).toHaveLength(2);
    expect(await syncedOf('Asked Two')).toBeNull();
  });

  // Bug caught: an approval that does not land the content, leaves the sync branch behind, or that
  // the next pass answers by sending the content again.
  test('approving lands both rules on the default branch and the next pass records them synced', async () => {
    const m = await modules();
    const [pending] = await requests('pending');
    const approved = await h.api(user, 'POST', `/api/v1/library-changes/${pending?.id}/approve`);
    expect(approved.status).toBe(200);
    const files = await mainFiles();
    for (const [name, text] of saved) {
      expect(files.get(ruleFilePath(name))).toEqual({ text });
    }
    expect((await m.repoGit.refsUnder(repo, 'refs/heads/hub/')).size).toBe(0);
    const mainAfter = await m.repoGit.tipOf(repo, 'refs/heads/main');
    await refresh();
    for (const [name, text] of saved) expect(await syncedOf(name)).toBe(text);
    expect(await m.repoGit.tipOf(repo, 'refs/heads/main')).toBe(mainAfter);
    expect(await requests('pending')).toHaveLength(0);
    expect(await m.RuleSyncProject.count({ where: { projectId } })).toBe(0);
  });

  // Bug caught: a rejected request that keeps collecting later saves on a branch nobody will merge,
  // so the rule never reaches the repository.
  test('after a rejection the next save starts a new branch and asks again', async () => {
    const m = await modules();
    await saveRule('Asked Three');
    const [asked] = await requests('pending');
    const thirdBranch = (asked?.proposed as { branch: string }).branch;
    expect(thirdBranch).not.toBe(firstBranch);
    const rejected = await h.api(user, 'POST', `/api/v1/library-changes/${asked?.id}/reject`, {});
    expect(rejected.status).toBe(200);
    const mainBefore = await m.repoGit.tipOf(repo, 'refs/heads/main');
    await saveRule('Asked Four');
    const [again] = await requests('pending');
    const fourthBranch = (again?.proposed as { branch: string }).branch;
    expect(fourthBranch).not.toBe(thirdBranch);
    expect(await m.repoGit.tipOf(repo, 'refs/heads/main')).toBe(mainBefore);
    // the rejected branch is gone and the new one holds only what the default branch lacks: both
    // rules, since Asked Three was never merged
    const refs = await m.repoGit.refsUnder(repo, 'refs/heads/hub/');
    expect([...refs.keys()]).toEqual([`refs/heads/${fourthBranch}`]);
    const files = await m.readRuleFiles(repo, [...refs.values()][0] ?? '');
    expect(files.has(ruleFilePath('Asked Three'))).toBe(true);
    expect(files.has(ruleFilePath('Asked Four'))).toBe(true);
  });
});

// One project with the merge switch on, whose sync request the owner merges outside the hub (as a
// pull request is merged on GitHub), so the hub has not yet recorded the file as agreed.
describe('a project with no GitHub repository: a rule deleted before its merge was seen', () => {
  // Bug caught (card #592): a rule deleted in the hub after its file reached the default branch but
  // before a pass recorded it as agreed was imported back as a new rule (Yinz rule 3524 became
  // 3550), and its file stayed in the repository.
  test('the file is removed through the sync request and the rule is not imported back', async () => {
    const m = await modules();
    const project = await h.newHubProject(user, 'Deleted');
    const repo = m.repoPath(project.id);
    const name = 'Gone Soon';
    const created = await h.api(user, 'POST', '/api/v1/rules', {
      name,
      description: 'D',
      content: 'text',
      trigger: { by: 'ALWAYS' },
      projectId: project.id,
    });
    expect(created.status).toBe(201);
    await m.withProjectLock(project.id, async () => undefined);
    const record = await m.RuleSyncFile.findOne({ where: { projectId: project.id } });
    expect(record?.syncedText).toBeNull();
    await commitToBranch(repo, 'main', { [ruleFilePath(name)]: ruleFileText(name, 'text') });

    expect((await h.api(user, 'DELETE', `/api/v1/rules/${created.json.id}`)).status).toBe(204);
    await m.withProjectLock(project.id, async () => undefined);

    expect(await m.Rule.count({ where: { userId: user, projectId: project.id } })).toBe(0);
    const [pending] = (
      await m.LibraryChange.findAll({ where: { userId: user, kind: 'git' } })
    ).filter(
      (change) =>
        change.status === 'pending' &&
        (change.proposed as { projectId: number }).projectId === project.id,
    );
    expect(pending).toBeDefined();
    const { branch } = pending?.proposed as { branch: string };
    const onBranch = await m.repoGit.tipOf(repo, `refs/heads/${branch}`);
    expect((await m.readRuleFiles(repo, onBranch ?? '')).has(ruleFilePath(name))).toBe(false);
  });
});
