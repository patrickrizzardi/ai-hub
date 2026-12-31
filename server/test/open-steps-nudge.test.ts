import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HubOps } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The nudge to tick steps (sessions/openStepsNudge.ts, wired in hubOpsElsewhere.ts): when a session
 * lands work (artifact_create, artifact_update, git_commit) and a card it holds has unticked steps,
 * its inbox gets one hub message naming the card and each open step. Over the real migrations and
 * a real database; the artifact ops are the real ones.
 */

const LIMITS: HubToolLimits = { toolTimeoutMs: 10_000, waitMs: 7_000 };
const FRAMES = [{ label: 'v1', kind: 'markdown' as const, content: 'hello' }];

let h: Harness;
let user = 0;
let agent = 0;
let accountId = 0;

// A session whose artifact ops are bound as a run's are, and whose inbox records what it is sent.
const session = async () => {
  const { default: Session } = await import('../database/models/Session');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const { setInbox } = await import('../modules/sessions/inbox');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId,
    userId: user,
    agentId: agent,
    projectId: null,
    noProject: true,
  });
  const inboxed: Array<string> = [];
  setInbox(sessionId, async (text) => {
    inboxed.push(text);
    return Promise.resolve();
  });
  const ops = opsMadeElsewhere(
    { userId: user, sessionId, agentId: agent },
    LIMITS,
    () => undefined,
    () => undefined,
  ) as unknown as HubOps;
  return { sessionId, ops, inboxed };
};

type CardStatus = 'inProgress' | 'needsReview';

// A card of the user's, held by `heldBy` when it is inProgress, with a step per entry of `steps`
// (its text, and whether it is ticked); answers the card's id and its steps' ids.
const card = async (
  status: CardStatus,
  heldBy: string,
  steps: Array<{ text: string; done: boolean }>,
) => {
  const { default: Task } = await import('../database/models/Task');
  const { default: TaskTodo } = await import('../database/models/TaskTodo');
  const row = await Task.create({
    userId: user,
    title: 'Nudged card',
    status,
    assignedAgentId: agent,
    ...(status === 'inProgress' ? { acceptedSessionId: heldBy } : {}),
  });
  const todos = await Promise.all(
    steps.map(async ({ text, done }, position) =>
      TaskTodo.create({ taskId: row.id, userId: user, text, done, position }),
    ),
  );
  return { id: Number(row.id), stepIds: todos.map((todo) => Number(todo.id)) };
};

beforeAll(async () => {
  h = await startHarness();
  user = await h.newUser();
  accountId = await h.newAccount(user);
  agent = await h.newAgent(user, {
    name: 'Designer',
    tools: ['mcp__hub__artifact_create', 'mcp__hub__artifact_update'],
  });
});

afterAll(async () => {
  await h.stop();
});

describe('landing work while a held card has open steps', () => {
  test('Medium: artifact_create and artifact_update each send one message naming the card and the open steps, and still succeed (bug: an agent that holds a card with open steps landing work and never being reminded to tick, or the nudge failing or blocking the landing call)', async () => {
    const { ops, sessionId, inboxed } = await session();
    const held = await card('inProgress', sessionId, [
      { text: 'draw the mockup', done: false },
      { text: 'already drawn', done: true },
      { text: 'write the copy', done: false },
    ]);
    const created = await ops.artifactCreate({ title: 'Mockup', frames: FRAMES });
    expect(created.version).toBe(1);
    expect(inboxed).toHaveLength(1);
    const [first, second] = [held.stepIds[0], held.stepIds[2]];
    expect(inboxed[0]).toContain(`Card #${held.id} "Nudged card"`);
    expect(inboxed[0]).toContain(`stepId ${first}: draw the mockup`);
    expect(inboxed[0]).toContain(`stepId ${second}: write the copy`);
    expect(inboxed[0]).not.toContain('already drawn');
    const updated = await ops.artifactUpdate({ artifact: created.id, title: 'Mockup 2' });
    expect(updated.id).toBe(created.id);
    expect(inboxed).toHaveLength(2);
  });

  test('Medium: git_commit sends the message after the commit succeeds, and a refused commit sends none (bug: an agent that holds a card with open steps landing work and never being reminded to tick)', async () => {
    const { withOpenStepsNudge } = await import('../modules/sessions/openStepsNudge');
    const { ops, sessionId, inboxed } = await session();
    const held = await card('inProgress', sessionId, [{ text: 'implement it', done: false }]);
    const landing = {
      git: {
        commit: async ({ message }: { message: string }) =>
          message === 'refused' ? Promise.reject(new Error('nothing to commit')) : 'committed',
      },
      artifactCreate: ops.artifactCreate,
      artifactUpdate: ops.artifactUpdate,
    } as unknown as Parameters<typeof withOpenStepsNudge>[0];
    const nudging = withOpenStepsNudge(landing, { userId: user, sessionId });
    await expect(nudging.git.commit({ message: 'refused' })).rejects.toThrow('nothing to commit');
    expect(inboxed).toHaveLength(0);
    expect(await nudging.git.commit({ message: 'feat: it' })).toBe('committed');
    expect(inboxed).toHaveLength(1);
    expect(inboxed[0]).toContain(`stepId ${held.stepIds[0]}: implement it`);
  });

  // The wrapper tested above is given a stub; this one proves hubOpsElsewhere wires it onto the real
  // git_commit, which commits in a real worktree of a project on the hub's own repository.
  test('Medium: the real git_commit of a session with a worktree sends the message, and a commit with nothing to commit sends none (bug: an agent that holds a card with open steps landing work and never being reminded to tick)', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
    const { setInbox } = await import('../modules/sessions/inbox');
    const { repoPath } = await import('../modules/worktrees/paths');
    const project = await h.newHubProject(user, 'Nudge repo');
    await commitToBranch(repoPath(project.id), 'main', { 'shared.txt': 'one\n' });
    const committer = await h.newAgent(user, {
      name: 'Committer',
      tools: ['mcp__hub__worktree_create', 'mcp__hub__git_commit'],
      projectIds: [project.id],
    });
    const sessionId = crypto.randomUUID();
    await Session.create({
      id: sessionId,
      accountId,
      userId: user,
      agentId: committer,
      projectId: project.id,
    });
    const inboxed: Array<string> = [];
    setInbox(sessionId, async (text) => {
      inboxed.push(text);
      return Promise.resolve();
    });
    const ops = opsMadeElsewhere(
      { userId: user, sessionId, agentId: committer },
      LIMITS,
      () => undefined,
      () => undefined,
    ) as unknown as HubOps;
    await ops.git.worktreeCreate({ branch: `nudge/${crypto.randomUUID().slice(0, 8)}` });
    const held = await card('inProgress', sessionId, [{ text: 'commit the work', done: false }]);
    const { default: Worktree } = await import('../database/models/Worktree');
    const path = (await Worktree.findOne({ where: { sessionId } }))?.path ?? '';
    await expect(ops.git.commit({ message: 'Nothing changed' })).rejects.toThrow();
    expect(inboxed).toHaveLength(0);
    await writeFile(join(path, 'work.ts'), 'export const work = 1;\n');
    await ops.git.commit({ message: 'Work', paths: ['work.ts'] });
    expect(inboxed).toHaveLength(1);
    expect(inboxed[0]).toContain(`stepId ${held.stepIds[0]}: commit the work`);
  });

  // The agent that holds no card must never be nudged: each row lands work that succeeds and sends
  // nothing to anyone.
  test.each([
    ['the session holds no card', async (_sessionId: string) => undefined],
    [
      "the session's card is not inProgress",
      async (sessionId: string) =>
        card('needsReview', sessionId, [{ text: 'left open', done: false }]),
    ],
    [
      "the session's card has every step ticked",
      async (sessionId: string) => card('inProgress', sessionId, [{ text: 'done', done: true }]),
    ],
    [
      'another session holds an inProgress card with open steps',
      async (_sessionId: string) => {
        const other = await session();
        await card('inProgress', other.sessionId, [{ text: 'not yours', done: false }]);
        return other;
      },
    ],
  ])(
    'Medium: no message when %s (bug: the reminder going to a session with no card, a card not inProgress, a card with every step ticked, or to the session that does not hold the card)',
    async (_name, arrange) => {
      const { ops, sessionId, inboxed } = await session();
      const other = await arrange(sessionId);
      const created = await ops.artifactCreate({ title: 'Quiet', frames: FRAMES });
      expect(created.version).toBe(1);
      expect(inboxed).toHaveLength(0);
      if (other !== undefined && 'inboxed' in other) expect(other.inboxed).toHaveLength(0);
    },
  );
});
