import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import Project from '../database/models/Project';
import Rule from '../database/models/Rules';
import Task from '../database/models/Task';
import { withProjectLock } from '../modules/worktrees/lock';
import { repoPath } from '../modules/worktrees/paths';
import { repoProjectOf } from '../modules/worktrees/project';
import { refreshShared } from '../modules/worktrees/shared';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * GET /rule-sync/conflicts (rulesSync/conflictList.ts): the open conflict cards with both full texts,
 * read from the sync record. Each step files one conflict through a real sync pass (a hub edit and a
 * repository edit of one rule) so the record and card are the sync's own.
 * High tier for the owner scoping (a conflict of another user's project would show its rule text);
 * Medium for the listing.
 */

let h: Harness;
let owner = 0;
let stranger = 0;

interface Setup {
  projectId: number;
  refresh: () => Promise<void>;
  ruleIds: Map<string, number>;
  repo: string;
}

const ruleFilePath = (name: string): string => `.claude/rules/${name}.md`;
const ruleFileText = (name: string, content: string): string =>
  `---\nname: ${name}\ndescription: D\n---\n\n${content}\n`;

// above the 20,000 characters a card's notes show
const longText = (label: string): string => Array(3_000).fill(`${label} line`).join('\n');

const setupProject = async (userId: number, name: string, rules: Array<string>): Promise<Setup> => {
  const project = await h.newHubProject(userId, name);
  const row = await Project.findByPk(project.id);
  await row?.update({ gitApprovals: { ...row.gitApprovals, merge: 'never' } });
  const repo = repoPath(project.id);
  const synced = await repoProjectOf(userId, project.id);
  const refresh = async (): Promise<void> =>
    withProjectLock(project.id, async () => refreshShared(synced));
  await commitToBranch(
    repo,
    'main',
    Object.fromEntries(rules.map((rule) => [ruleFilePath(rule), ruleFileText(rule, 'agreed')])),
  );
  await refresh();
  const ruleIds = new Map<string, number>();
  for (const rule of rules) {
    const saved = await Rule.findOne({ where: { userId, projectId: project.id, name: rule } });
    ruleIds.set(rule, saved?.id ?? 0);
  }
  return { projectId: project.id, refresh, ruleIds, repo };
};

// Changes the rule on both sides and runs a pass, which files the conflict card.
const conflictOn = async (
  userId: number,
  setup: Setup,
  name: string,
  texts: { hub: string; repository: string },
): Promise<void> => {
  await commitToBranch(setup.repo, 'main', {
    [ruleFilePath(name)]: ruleFileText(name, texts.repository),
  });
  const saved = await h.api(userId, 'PUT', `/api/v1/rules/${setup.ruleIds.get(name)}`, {
    name,
    description: 'D',
    content: texts.hub,
    trigger: { by: 'ALWAYS' },
    roleIds: [],
    projectId: setup.projectId,
  });
  expect(saved.status).toBe(200);
  await setup.refresh();
};

const cardOf = async (setup: Setup, name: string): Promise<Task> => {
  const card = await Task.findOne({
    where: { projectId: setup.projectId, title: `Rule sync conflict: ${name}` },
  });
  if (card === null) throw new Error(`no conflict card for ${name}`);
  return card;
};

const moveCard = async (userId: number, card: Task, body: Record<string, unknown>) => {
  const moved = await h.api(userId, 'POST', `/api/v1/tasks/${card.id}/move`, {
    version: card.version,
    ...body,
  });
  expect(moved.status).toBe(200);
};

let ownerSide: Setup;
let strangerSide: Setup;
const HUB_LONG = longText('hub');
const REPOSITORY_LONG = longText('repository');

beforeAll(async () => {
  h = await startHarness();
  owner = await h.newUser();
  stranger = await h.newUser();
});

afterAll(async () => {
  await h.stop();
});

describe('GET /rule-sync/conflicts', () => {
  test('setup: the owner and a stranger each have a project with three synced rules', async () => {
    ownerSide = await setupProject(owner, 'Mine', ['live', 'decided', 'cancelled']);
    strangerSide = await setupProject(stranger, 'Theirs', ['theirs']);
  });

  test('step: the owner’s long conflict', async () => {
    await conflictOn(owner, ownerSide, 'live', { hub: HUB_LONG, repository: REPOSITORY_LONG });
  });

  test('step: the owner’s conflict that will be approved', async () => {
    await conflictOn(owner, ownerSide, 'decided', { hub: 'hub two', repository: 'repo two' });
  });

  test('step: the owner’s conflict that will be cancelled', async () => {
    await conflictOn(owner, ownerSide, 'cancelled', {
      hub: 'hub three',
      repository: 'repo three',
    });
  });

  test('step: the stranger’s conflict', async () => {
    await conflictOn(stranger, strangerSide, 'theirs', { hub: 'secret hub', repository: 'secret' });
  });

  test('step: the owner approves one card and cancels another', async () => {
    await moveCard(owner, await cardOf(ownerSide, 'decided'), {
      to: 'inProgress',
      decision: 'approved',
    });
    await ownerSide.refresh();
    await moveCard(owner, await cardOf(ownerSide, 'cancelled'), { to: 'cancelled' });
  });

  // Bug caught: the Inbox diff showing text from the card's notes (cut at 20,000 characters) instead
  // of the whole texts, or listing a conflict that is decided or cancelled and so has nothing to ask.
  test('lists only the open conflict, with both texts whole', async () => {
    const answer = await h.api(owner, 'GET', '/api/v1/rule-sync/conflicts');
    expect(answer.status).toBe(200);
    expect(answer.json).toEqual({
      conflicts: [
        {
          taskId: (await cardOf(ownerSide, 'live')).id,
          projectId: ownerSide.projectId,
          path: ruleFilePath('live'),
          hubText: ruleFileText('live', HUB_LONG),
          fileText: ruleFileText('live', REPOSITORY_LONG),
        },
      ],
    });
    expect(HUB_LONG.length).toBeGreaterThan(20_000);
  });

  // Bug caught (authorization): another user's conflict, with their rule text, listed to the caller.
  test('lists only the caller’s own conflicts', async () => {
    const theirs = await h.api(stranger, 'GET', '/api/v1/rule-sync/conflicts');
    expect(theirs.status).toBe(200);
    const strangerConflicts = theirs.json.conflicts as Array<{
      projectId: number;
      hubText: string;
    }>;
    expect(strangerConflicts.map((one) => one.projectId)).toEqual([strangerSide.projectId]);
    expect(strangerConflicts[0]?.hubText).toContain('secret hub');
    const mine = await h.api(owner, 'GET', '/api/v1/rule-sync/conflicts');
    expect(JSON.stringify(mine.json)).not.toContain('secret');
  });

  // Bug caught: a conflict that vanishes from the Inbox when its project is not in a readable git
  // state (the list must read the record, not the repository). The state is set after the sync pass
  // filed the card: a pass cannot file a conflict on a project it cannot read.
  test('an open conflict is still listed when its project has failed', async () => {
    const row = await Project.findByPk(ownerSide.projectId);
    await row?.update({ status: 'failed', failure: 'The clone failed' });
    const answer = await h.api(owner, 'GET', '/api/v1/rule-sync/conflicts');
    expect(answer.status).toBe(200);
    expect(
      (answer.json.conflicts as Array<{ path: string }>).map((conflict) => conflict.path),
    ).toEqual([ruleFilePath('live')]);
  });
});
