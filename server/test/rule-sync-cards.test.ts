import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import Rule from '../database/models/Rules';
import RuleSyncFile from '../database/models/RuleSyncFile';
import Task from '../database/models/Task';
import { repoGit } from '../modules/git/repoGit';
import { readRuleFileAt } from '../modules/rulesSync/repoFiles';
import { withProjectLock } from '../modules/worktrees/lock';
import { repoPath } from '../modules/worktrees/paths';
import { repoProjectOf } from '../modules/worktrees/project';
import { refreshShared } from '../modules/worktrees/shared';
import Project from '../database/models/Project';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The owner's answers to a rule file the hub cannot import (rulesSync/unimportable.ts, routes in
 * transport/http/ruleSync.ts), on a project with no GitHub repository and its merge switch off, so
 * the fixed file lands on the default branch at once. The sync files the cards (a real pass over a
 * real hub repository); the owner then reads, checks, fixes or dismisses them through HTTP.
 * High tier (data integrity: a rule imported from a file that was never fixed, a fix that rewrites
 * more than the field sent, or a card asked again after it was answered).
 */

let h: Harness;
let owner: number;
let other: number;
let project: { id: number };
let repo = '';

const LONG = `Branch names ${'and more words '.repeat(22)}`.trim();
const rulesFolder = '.claude/rules';

const refresh = async (): Promise<void> => {
  const row = await repoProjectOf(owner, project.id);
  await withProjectLock(project.id, async () => refreshShared(row));
};

const mainTip = async (): Promise<string> => {
  const tip = await repoGit.tipOf(repo, 'refs/heads/main');
  if (tip === null) throw new Error('no main');
  return tip;
};

const fileOnMain = async (name: string): Promise<string | null> => {
  const file = await readRuleFileAt(repo, await mainTip(), `${rulesFolder}/${name}.md`);
  if (file === null || 'unreadable' in file) return null;
  return file.text;
};

const cardOf = async (path: string): Promise<number> => {
  const record = await RuleSyncFile.findOne({ where: { projectId: project.id, path } });
  if (record?.conflictTaskId == null) throw new Error(`no card for ${path}`);
  return record.conflictTaskId;
};

const route = (taskId: number, action = ''): string =>
  `/api/v1/rule-sync/unimportable/${taskId}${action}`;

beforeAll(async () => {
  h = await startHarness();
  owner = await h.newUser();
  other = await h.newUser();
  project = await h.newHubProject(owner, 'Yinz');
  const row = await Project.findByPk(project.id);
  await row?.update({ gitApprovals: { ...row.gitApprovals, merge: false } });
  repo = repoPath(project.id);
  // a rule that already holds the name `branching` in another project of the same user
  const elsewhere = await h.newHubProject(owner, 'Thrively');
  await Rule.create({
    userId: owner,
    projectId: elsewhere.id,
    name: 'branching',
    description: 'Elsewhere',
    content: 'x',
    trigger: { by: 'ALWAYS' },
  });
  await commitToBranch(repo, 'main', {
    [`${rulesFolder}/long.md`]: `---\nname: long\ndescription: ${LONG}\npaths:\n  - src/**\n---\n\n## Long\n\nBody  keeps\n`,
    [`${rulesFolder}/branching.md`]: '## Branching\n\nNobody pushes to main.\n',
    [`${rulesFolder}/broken.md`]: '---\nname: [\n---\nBody\n',
    [`${rulesFolder}/other.md`]: `---\nname: other\ndescription: ${LONG}\n---\n\nBody\n`,
  });
  await refresh();
});

afterAll(async () => {
  await h.stop();
});

describe('the card says what is wrong', () => {
  // Bug caught: a card the client cannot tell from any other, or a problem given as a sentence the
  // client has to parse (field, value and limit missing).
  test('lists each open card with its problems as data', async () => {
    const answer = await h.api(owner, 'GET', '/api/v1/rule-sync/unimportable');
    expect(answer.status).toBe(200);
    const byPath = new Map(
      (answer.json.cards as Array<{ path: string }>).map((card) => [card.path, card]),
    );
    expect([...byPath.keys()].sort()).toEqual([
      `${rulesFolder}/branching.md`,
      `${rulesFolder}/broken.md`,
      `${rulesFolder}/long.md`,
      `${rulesFolder}/other.md`,
    ]);
    expect(byPath.get(`${rulesFolder}/long.md`)).toMatchObject({
      projectId: project.id,
      projectName: 'Yinz',
      open: true,
      hasFrontmatter: true,
      fixable: true,
      limits: { nameMax: 120, descriptionMax: 255 },
      fields: { name: 'long', description: LONG, trigger: { by: 'GLOB', globs: ['src/**'] } },
      problems: [
        {
          kind: 'descriptionTooLong',
          field: 'description',
          value: LONG,
          length: LONG.length,
          limit: 255,
          message: `The description is ${LONG.length} characters; the limit is 255.`,
        },
      ],
    });
    expect(byPath.get(`${rulesFolder}/broken.md`)).toMatchObject({
      fixable: false,
      problems: [{ kind: 'fileUnfixable', field: 'file' }],
    });
  });

  // Bug caught: the name clash reported without the rule and project it clashes with, or a file
  // with no frontmatter reported as having some.
  test('a name used in another project says which', async () => {
    const taskId = await cardOf(`${rulesFolder}/branching.md`);
    const answer = await h.api(owner, 'GET', route(taskId));
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({
      hasFrontmatter: false,
      fixable: true,
      fields: { name: 'branching' },
      problems: [
        {
          kind: 'nameTaken',
          field: 'name',
          value: 'branching',
          clash: { projectName: 'Thrively' },
        },
      ],
    });
  });

  test("another user's card, and a task that is no such card, answer 404", async () => {
    const taskId = await cardOf(`${rulesFolder}/long.md`);
    expect((await h.api(other, 'GET', route(taskId))).status).toBe(404);
    expect((await h.api(owner, 'GET', route(999_999))).json.code).toBe('notUnimportableCard');
    expect((await h.api(other, 'GET', '/api/v1/rule-sync/unimportable')).json.cards).toEqual([]);
  });
});

describe('fix and import', () => {
  // Bug caught: an over-long description cut to fit, a free name reported taken, or a check that
  // writes.
  test('the check judges the fields as the fix would and writes nothing', async () => {
    const taskId = await cardOf(`${rulesFolder}/long.md`);
    const before = await mainTip();
    const stillLong = await h.api(owner, 'POST', route(taskId, '/check'), {
      description: LONG.slice(0, 260),
    });
    expect(stillLong.json.problems).toMatchObject([{ kind: 'descriptionTooLong', length: 260 }]);
    const fine = await h.api(owner, 'POST', route(taskId, '/check'), { description: 'Short' });
    expect(fine.json.problems).toEqual([]);
    const clash = await h.api(owner, 'POST', route(taskId, '/check'), {
      description: 'Short',
      name: 'branching',
    });
    expect(clash.json.problems).toMatchObject([{ kind: 'nameTaken' }]);
    expect(await mainTip()).toBe(before);
    expect(await Rule.count({ where: { projectId: project.id } })).toBe(0);
  });

  // Bug caught: a fix that imports a value the library would refuse, imports anyway after a refusal,
  // or an error that does not name the field.
  test('a field that is still wrong, a taken name and an empty body are refused by name', async () => {
    const taskId = await cardOf(`${rulesFolder}/long.md`);
    const tooLong = await h.api(owner, 'POST', route(taskId, '/fix'), {
      description: LONG.slice(0, 260),
    });
    expect(tooLong.status).toBe(400);
    expect(tooLong.json.code).toBe('invalidField');
    expect(tooLong.json.issues).toEqual([
      { path: 'description', message: `The description is 260 characters; the limit is 255.` },
    ]);
    const taken = await h.api(owner, 'POST', route(taskId, '/fix'), {
      name: 'branching',
      description: 'Short',
    });
    expect(taken.status).toBe(409);
    expect(taken.json.code).toBe('nameTaken');
    expect(taken.json.issues).toMatchObject([{ path: 'name' }]);
    expect((await h.api(owner, 'POST', route(taskId, '/fix'), {})).json.code).toBe(
      'nothingToChange',
    );
    expect((await h.api(owner, 'POST', route(taskId, '/fix'), { name: '  ' })).status).toBe(400);
    expect((await h.api(owner, 'POST', route(taskId, '/fix'), { other: 1 })).status).toBe(400);
    const broken = await cardOf(`${rulesFolder}/broken.md`);
    const unfixable = await h.api(owner, 'POST', route(broken, '/fix'), { name: 'x' });
    expect(unfixable.status).toBe(409);
    expect(unfixable.json.code).toBe('fileNotFixable');
    expect(await Rule.count({ where: { projectId: project.id } })).toBe(0);
    expect((await Task.findByPk(taskId))?.status).toBe('blocked');
  });

  // Bug caught: a description fix that rewrites the body or the other fields, a rule not imported, a
  // card left open, or a file the next pass reverts or asks about again.
  test('a description fix rewrites only that field, imports the rule and closes the card', async () => {
    const taskId = await cardOf(`${rulesFolder}/long.md`);
    const answer = await h.api(owner, 'POST', route(taskId, '/fix'), { description: 'Short' });
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({
      ruleName: 'long',
      path: `${rulesFolder}/long.md`,
      published: { kind: 'landed' },
      task: { id: taskId, status: 'done' },
    });
    expect(await fileOnMain('long')).toBe(
      '---\nname: long\ndescription: Short\npaths:\n  - src/**\n---\n\n## Long\n\nBody  keeps\n',
    );
    const rule = await Rule.findOne({ where: { projectId: project.id, name: 'long' } });
    expect(rule).toMatchObject({
      description: 'Short',
      trigger: { by: 'GLOB', globs: ['src/**'] },
    });
    // the next pass finds the rule and the file agreed: no commit, no card, the record clean
    const tip = await mainTip();
    await refresh();
    expect(await mainTip()).toBe(tip);
    expect(await Rule.count({ where: { projectId: project.id, name: 'long' } })).toBe(1);
    expect((await Task.findByPk(taskId))?.status).toBe('done');
    const record = await RuleSyncFile.findOne({
      where: { projectId: project.id, path: `${rulesFolder}/long.md` },
    });
    expect(record).toMatchObject({ conflictKind: null, ruleId: rule?.id });
    // once the pass has settled the path, the task is no longer one of these cards
    expect((await h.api(owner, 'POST', route(taskId, '/fix'), { description: 'x' })).status).toBe(
      404,
    );
  });

  // Bug caught: a rename that changes more than `name:`, moves the file, or adds a description the
  // file never had.
  test('a rename of a file with no frontmatter adds only name and keeps the path', async () => {
    const taskId = await cardOf(`${rulesFolder}/branching.md`);
    const answer = await h.api(owner, 'POST', route(taskId, '/fix'), { name: 'branching-yinz' });
    expect(answer.status).toBe(200);
    expect(answer.json.ruleName).toBe('branching-yinz');
    expect(await fileOnMain('branching')).toBe(
      '---\nname: branching-yinz\n---\n\n## Branching\n\nNobody pushes to main.\n',
    );
    expect(await fileOnMain('branching-yinz')).toBeNull();
    expect(
      await Rule.findOne({ where: { projectId: project.id, name: 'branching-yinz' } }),
    ).toMatchObject({ description: 'Branching' });
  });
});

describe('dismiss', () => {
  // Bug caught: a dismissed card that imports the rule, stays open, or is filed again by the next
  // pass while the file has not changed.
  test('closes the card, imports nothing, and is not asked again until the file changes', async () => {
    const taskId = await cardOf(`${rulesFolder}/other.md`);
    const answer = await h.api(owner, 'POST', route(taskId, '/dismiss'));
    expect(answer.status).toBe(200);
    expect(answer.json.task).toMatchObject({ id: taskId, status: 'cancelled' });
    expect(await Rule.count({ where: { projectId: project.id, name: 'other' } })).toBe(0);
    await refresh();
    expect(await cardOf(`${rulesFolder}/other.md`)).toBe(taskId);
    expect((await Task.findByPk(taskId))?.status).toBe('cancelled');
    const listed = await h.api(owner, 'GET', '/api/v1/rule-sync/unimportable');
    expect(
      (listed.json.cards as Array<{ taskId: number }>).map((card) => card.taskId),
    ).not.toContain(taskId);
    expect((await h.api(owner, 'POST', route(taskId, '/dismiss'))).json.code).toBe('cardClosed');
    expect((await h.api(other, 'POST', route(taskId, '/dismiss'))).status).toBe(404);
    await commitToBranch(repo, 'main', {
      [`${rulesFolder}/other.md`]: `---\nname: other\ndescription: ${LONG} again\n---\n\nBody\n`,
    });
    await refresh();
    expect(await cardOf(`${rulesFolder}/other.md`)).not.toBe(taskId);
  });
});
