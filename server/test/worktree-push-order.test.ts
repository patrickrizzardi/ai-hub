import { afterAll, beforeAll, expect, test } from 'bun:test';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The push of a changed worktree row to the owner's clients (worktrees/store.ts publishWorktree),
 * on a real hub repository and the real database. Medium tier: a push that arrives out of order
 * brings a removed worktree back in the Editor's list, because the client drops a removed row and
 * would add a late "active" one again.
 */

let h: Harness;
let userId = 0;
let projectId = 0;

beforeAll(async () => {
  h = await startHarness();
  userId = await h.newUser();
  projectId = (await h.newHubProject(userId, 'push-order')).id;
  const { repoPath } = await import('../modules/worktrees/paths');
  await commitToBranch(repoPath(projectId), 'main', { 'README.md': 'x\n' });
});

afterAll(async () => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher(() => undefined);
  await h.stop();
});

const rowOf = async (
  attributes: { projectId: number; status: 'active' | 'removed' },
  id: number,
): Promise<import('../database/models/Worktree').default> => {
  const { default: Worktree } = await import('../database/models/Worktree');
  const now = new Date();
  const row = Worktree.build({
    userId,
    projectId: attributes.projectId,
    sessionId: null,
    kind: 'owner',
    branch: `push-${id}`,
    baseBranch: 'main',
    path: `/nowhere/${id}`,
    startSha: null,
  });
  row.set({ id, status: attributes.status, createdAt: now, updatedAt: now });
  return row;
};

// Resolves with the worktree views the hub pushes, once `count` of them have left.
const collectPushes = async (
  push: () => void,
  count: number,
): Promise<{ id: number; status: string; defaultBranch: string | null }[]> => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  const pushed: { id: number; status: string; defaultBranch: string | null }[] = [];
  const done = new Promise<void>((resolve) => {
    setRowUpdatePublisher((_user, message) => {
      if (message.type !== 'rowUpdated' || message.kind !== 'worktree') return;
      pushed.push({
        id: message.row.id,
        status: message.row.status,
        defaultBranch: message.row.defaultBranch,
      });
      if (pushed.length === count) resolve();
    });
  });
  push();
  await done;
  return pushed;
};

// Bug caught: pushes of one row that leave out of order. The first push reads a real repository's
// default branch (slow); the second is for a project that is gone (a single query), so unchained
// it overtakes the first and a removed row is followed by a stale active one.
test('worktree rows are pushed in the order the hub changed them', async () => {
  const { publishWorktree } = await import('../modules/worktrees/store');
  const stale = await rowOf({ projectId, status: 'active' }, 9001);
  const removed = await rowOf({ projectId: 2_000_000_000, status: 'removed' }, 9001);
  const pushed = await collectPushes(() => {
    publishWorktree(stale);
    publishWorktree(removed);
  }, 2);
  expect(pushed.map((view) => view.status)).toEqual(['active', 'removed']);
  expect(pushed[0]?.defaultBranch).toBe('main');
});

// Bug caught: a failed default branch read dropped the push, leaving clients stale until they
// reconnect. A project whose stored GitHub address is malformed makes the read throw.
test('a failed default branch read still pushes the row, with no default branch', async () => {
  const { publishWorktree } = await import('../modules/worktrees/store');
  const { default: Project } = await import('../database/models/Project');
  const broken = (await h.newHubProject(userId, 'push-broken')).id;
  await Project.sequelize?.query(
    `UPDATE projects SET "githubUrl" = 'not-an-address' WHERE id = ${broken}`,
  );
  const original = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]): void => {
    logged.push(args);
  };
  try {
    const row = await rowOf({ projectId: broken, status: 'active' }, 9002);
    const pushed = await collectPushes(() => publishWorktree(row), 1);
    expect(pushed).toEqual([{ id: 9002, status: 'active', defaultBranch: null }]);
    expect(String(logged[0]?.[0])).toContain(`project ${broken}`);
  } finally {
    console.error = original;
  }
});
