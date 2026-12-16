import { runWatchOps } from '../ciRunWatch';
import type { RunReportDeps, RunWatchContext } from '../ciRunWatch';
import { loadRedactor } from '../secrets';
import { gitTokenOf } from '../worktrees';
import { holdSignal } from './holdSignal';
import { failingJobLog } from './hubGitCi';
import { boundary, capped, short } from './hubGitContext';
import type { GitContext } from './hubGitContext';
import { checkedBranch, checkedWorkflow } from './hubGitWorkflows';
import { markSessionWaiting } from './sessions';

export const runReportDeps: RunReportDeps = {
  tokenOf: gitTokenOf,
  failingJobLog,
  shortSha: short,
  textFor: async (userId, build) => {
    const redactor = await loadRedactor(userId);
    const { fence, note } = boundary();
    const text = await build(fence);
    const outsideNote = note();
    return capped(redactor.text(outsideNote === null ? text : `${outsideNote}\n${text}`));
  },
};

const contextOf = (ctx: GitContext, refuse: RunWatchContext['refuse']): RunWatchContext => ({
  userId: ctx.userId,
  sessionId: ctx.sessionId,
  guarded: ctx.guarded,
  projectOf: ctx.projectOf,
  refuse,
  checkedBranch,
  checkedWorkflow,
  holdSignal: () => holdSignal(ctx.sessionId, ctx.userId),
  markWaiting: () => markSessionWaiting(ctx.userId, ctx.sessionId, 'checks'),
});

export const runWatchGitOps = (
  ctx: GitContext,
  limits: { waitMs: number },
  refuse: RunWatchContext['refuse'],
): ReturnType<typeof runWatchOps> => runWatchOps(runReportDeps, contextOf(ctx, refuse), limits);
