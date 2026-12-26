import { HubToolError } from '../claude/tools/contract';
import type { GitOps } from '../claude/tools/contract';
import type { GitReadOps } from '../claude/tools/gitReadOps';
import type { HubToolLimits } from '../claude/tools/settings';
import { repoGit } from '../git/repoGit';
import { githubApi } from '../github/client';
import { isBranchName } from '../../../shared/validation/Worktree';
import { heldNote, mergeGate } from '../autoMerge/autoMerge';
import { mergeSettingLine } from './mergeSettingLine';
import { notReadyNote } from '../autoMerge/notReadyNote';
import { assertNotReview, requestFields } from '../worktrees/gated';
import { readPull, repoInfo } from '../worktrees/github';
import type { PullSummary } from '../worktrees/github';
import { repoPath } from '../worktrees/paths';
import { gitTokenOf } from '../worktrees/project';
import { reconcileSiblingOpenPull } from '../worktrees';
import { pickPull } from '../worktrees/pull';
import { ciOps } from './hubGitCi';
import { pullReadOps } from './hubGitPulls';
import { heldProofSuffix, proofOps } from './hubGitProof';
import { runWatchGitOps } from './runWatchWiring';
import { workflowOps } from './hubGitWorkflows';
import { markReadyAndTell, openForBranch } from './hubGitBranchPull';
import { pullLine, short } from './hubGitContext';
import type { Fence, GitContext } from './hubGitContext';
import type { LocalOps } from './hubGitLocal';

/*
 * The GitHub ops (claude/tools/github.ts): pull requests and issues here, CI in hubGitCi.ts, over
 * GitHub's REST API with the owner's token, in the session's project's repository only; with no
 * number named, the pull request is the session's own worktree branch's, or that of the branch the
 * call names (a `branch` field: any branch pushed to the project's repository, with no worktree
 * needed), found by head branch (worktrees/pull.ts). A branch may have one open pull request per
 * base branch: pr_create checks for one into the same base only, and the other tools take a `base`
 * that picks among several open ones, refusing, never guessing, when it is needed and missing. What
 * GitHub returns, which anyone could have written (titles, refs, names, bodies, comments, reviews),
 * passes through the answer's fence (hubGitContext.ts),
 * and what the agent sends out (titles, bodies, comments) is scrubbed of the user's secret values.
 * Lists are read page by page to their end. See hubGit.ts for what every op shares.
 */

// comments of a thread shown in a read: the last ones
const COMMENTS_SHOWN = 20;

interface Comment {
  user?: { login?: string };
  body?: string | null;
  created_at?: string;
}

interface Review {
  user?: { login?: string };
  state?: string;
  body?: string | null;
}

const reviewLine = (review: Review, fence: Fence): string =>
  `--- ${fence(review.user?.login ?? 'someone')}: ${review.state ?? '?'}${(review.body ?? '').trim() === '' ? '' : `\n${fence((review.body ?? '').trim())}`}`;

interface IssueAnswer {
  number: number;
  title?: string;
  state?: string;
  body?: string | null;
  html_url?: string;
  user?: { login?: string };
  labels?: Array<{ name?: string } | string>;
  comments?: number;
  pull_request?: unknown;
}

const labelNames = (labels: IssueAnswer['labels']): string =>
  (labels ?? [])
    .map((label) => (typeof label === 'string' ? label : (label.name ?? '')))
    .filter((name) => name !== '')
    .join(', ');

const mergeableText = (mergeable: boolean | null): string => {
  if (mergeable === null) return 'not worked out by GitHub yet; read it again shortly';
  return mergeable ? 'yes' : 'no';
};

type PullIssueOps =
  | 'prCreate'
  | 'prRead'
  | 'prComment'
  | 'prUpdate'
  | 'prMerge'
  | 'issueRead'
  | 'issueList'
  | 'issueComment'
  | 'issueCreate';

// A number names its pull request outright; a base beside it would be ignored, so it is refused.
const refuseBaseWithNumber = (number: number | undefined, base: string | undefined): void => {
  if (number !== undefined && base !== undefined) {
    throw new HubToolError(
      'Give a number or a base, not both: a number already names the pull request.',
    );
  }
};

const siblingKeptText = (
  sibling: { number: number; baseRef: string } | null,
  { branch, deleteBranch }: { branch: string; deleteBranch: boolean },
): string =>
  sibling === null
    ? ''
    : `While pull request #${sibling.number} (into ${sibling.baseRef}) is open from ${branch}, the branch is kept on GitHub${deleteBranch ? ' although deleting it was asked for' : ''}, and your worktree and its local branch are kept.`;

// Pull requests and issues.
const pullIssueOps = (ctx: GitContext): Pick<GitOps, PullIssueOps> => {
  const {
    userId,
    sessionId,
    guarded,
    projectOf,
    worktreeOf,
    targetOf,
    proposerReason,
    gated,
    pullOrRefuse,
    scrubOut,
  } = ctx;
  // every comment, page by page, of which the last COMMENTS_SHOWN are shown
  const comments = async (
    token: string,
    slug: string,
    number: number,
    fence: Fence,
  ): Promise<Array<string>> => {
    const { items: list, more } = await githubApi.list<Comment>(
      token,
      `/repos/${slug}/issues/${number}/comments?per_page=100`,
    );
    const shown = list.slice(-COMMENTS_SHOWN);
    return [
      `Comments: ${more ? 'more than ' : ''}${list.length}${list.length > shown.length ? `, the last ${shown.length} ${more ? 'of those read ' : ''}shown` : ''}`,
      ...shown.map(
        (comment) =>
          `--- ${fence(comment.user?.login ?? 'someone')} at ${comment.created_at ?? '?'}:\n${fence((comment.body ?? '').trim())}`,
      ),
    ];
  };

  return {
    prCreate: async ({ title, body, base, draft, branch, reason }) =>
      guarded('mcp__hub__pr_create', async (fence) => {
        const target = await targetOf(branch);
        const { project, row } = target;
        if (row !== null) assertNotReview(row, 'pr_create');
        const token = await gitTokenOf(userId);
        if (row === null) {
          return openForBranch(
            ctx,
            { token, project, branch: target.branch },
            {
              title,
              body,
              base,
              draft,
              reason,
              fence,
            },
          );
        }
        const repoDir = repoPath(row.projectId);
        const into = base ?? row.baseBranch;
        if (!isBranchName(into)) throw new HubToolError(`${into} is not a branch name.`);
        // one open pull request per base: another base's does not count as this one
        const already = await pickPull(token, project.slug, { branch: row.branch, row }, into);
        if (already.kind === 'found') {
          if (row.prNumber !== already.pull.number) {
            await row.update({ prNumber: already.pull.number });
          }
          return `Your branch already has an open pull request into ${fence(into)}: ${pullLine(already.pull, fence)}. Change it with pr_update.`;
        }
        const { head } = await repoGit.status(repoDir, row.path);
        if (head === null || head !== (await repoGit.remoteTip(repoDir, row.branch))) {
          throw new HubToolError(
            `Your latest commit ${short(head)} is not on GitHub yet: push it (git_push) first; a pull request is opened from the branch on GitHub.`,
          );
        }
        const fields = requestFields(project, 'prCreate', {
          name: `Open a pull request from ${row.branch} into ${into} in ${project.slug}`,
          worktreeId: row.id,
          branch: row.branch,
          commit: head,
          base: into,
          sessionId,
          title: await scrubOut(title),
          content: await scrubOut(body),
          draft: draft !== false,
          detail: `Opens a ${draft === false ? '' : 'draft '}pull request in github.com/${project.slug} from ${row.branch} (at ${short(head)}) into ${into}, titled "${await scrubOut(title)}".`,
        });
        const answer = await gated(
          project,
          fields,
          proposerReason(reason, `The agent asks to open a pull request for ${row.branch}.`),
        );
        const note = await notReadyNote(userId, project, { token, baseRef: into });
        return note === '' ? answer : `${answer} ${note}`;
      }),

    prRead: async ({ number, base }) =>
      guarded('mcp__hub__pr_read', async (fence) => {
        refuseBaseWithNumber(number, base);
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const pull: PullSummary =
          number === undefined
            ? await pullOrRefuse(token, await targetOf(undefined), { base, fence })
            : await readPull(token, project.slug, number);
        const { items: reviews } = await githubApi.list<Review>(
          token,
          `/repos/${project.slug}/pulls/${pull.number}/reviews?per_page=100`,
        );
        return [
          `Pull request ${pullLine(pull, fence)}`,
          `Mergeable: ${mergeableText(pull.mergeable)} (${pull.mergeableState})`,
          mergeSettingLine(project.gitApprovals.merge),
          ...(await heldNote(userId, project.id, pull, fence)),
          `Body:\n${pull.body.trim() === '' ? '(empty)' : fence(pull.body.trim())}`,
          `Reviews: ${reviews.length}`,
          ...reviews.map((review) => reviewLine(review, fence)),
          ...(await comments(token, project.slug, pull.number, fence)),
        ].join('\n');
      }),

    prComment: async ({ body, number, base }) =>
      guarded('mcp__hub__pr_comment', async (fence) => {
        refuseBaseWithNumber(number, base);
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        let target = number;
        if (target === undefined) {
          target = (await pullOrRefuse(token, await targetOf(undefined), { base, fence })).number;
        } else {
          await readPull(token, project.slug, target);
        }
        const made = await githubApi.request<{ html_url?: string }>(
          token,
          'POST',
          `/repos/${project.slug}/issues/${target}/comments`,
          { body: await scrubOut(body) },
        );
        return `Commented on pull request #${target}: ${fence(made.html_url ?? '')}`;
      }),

    prUpdate: async ({ title, body, state, readyForReview, branch, base }) =>
      guarded('mcp__hub__pr_update', async (fence) => {
        if (
          title === undefined &&
          body === undefined &&
          state === undefined &&
          readyForReview === undefined
        ) {
          throw new HubToolError('Nothing to change: give a title, body, state or readyForReview.');
        }
        const target = await targetOf(branch);
        const { project } = target;
        const token = await gitTokenOf(userId);
        const pull = await pullOrRefuse(token, target, { base, fence });
        if (pull.merged) {
          throw new HubToolError(
            `Pull request #${pull.number} is merged; it can no longer be changed.`,
          );
        }
        const fieldsChanged = title !== undefined || body !== undefined || state !== undefined;
        const updated = fieldsChanged
          ? await githubApi.request<{ number?: number }>(
              token,
              'PATCH',
              `/repos/${project.slug}/pulls/${pull.number}`,
              {
                ...(title === undefined ? {} : { title: await scrubOut(title) }),
                ...(body === undefined ? {} : { body: await scrubOut(body) }),
                ...(state === undefined ? {} : { state }),
              },
            )
          : null;
        if (readyForReview === true && pull.draft) {
          await markReadyAndTell({ userId, project, token }, pull.number, fence);
        }
        const now = await readPull(token, project.slug, updated?.number ?? pull.number);
        return `Updated pull request #${pull.number}. Now: ${pullLine(now, fence)}${await heldProofSuffix(project, token, now, { markedReady: readyForReview === true, fence })}`;
      }),

    prMerge: async ({ method, deleteBranch = true, base, reason }) =>
      guarded('mcp__hub__pr_merge', async (fence) => {
        const { project, row } = await worktreeOf();
        assertNotReview(row, 'pr_merge');
        const token = await gitTokenOf(userId);
        const pull = await pullOrRefuse(
          token,
          { project, branch: row.branch, row },
          { base, fence },
        );
        if (pull.merged) return `Pull request #${pull.number} is merged already.`;
        if (pull.state !== 'open') {
          throw new HubToolError(`Pull request #${pull.number} is closed; it cannot be merged.`);
        }
        const { mergeMethods } = await repoInfo(token, project.slug);
        const how = method ?? mergeMethods[0];
        if (how === undefined || !mergeMethods.includes(how)) {
          throw new HubToolError(
            `The repository does not allow ${how ?? 'any'} merges; it allows: ${mergeMethods.join(', ') || 'none'}.`,
          );
        }
        // read now and again when the merge runs: deleting the head branch closes every other pull
        // request from it, so while one is open the branch and the worktree are kept
        const sibling = await reconcileSiblingOpenPull({ token, project }, row.branch, pull.number);
        const keptText = siblingKeptText(sibling, { branch: row.branch, deleteBranch });
        const fields = requestFields(project, 'prMerge', {
          name: `Merge pull request #${pull.number} (${row.branch} into ${pull.baseRef}) in ${project.slug}`,
          worktreeId: row.id,
          branch: row.branch,
          commit: pull.headSha,
          base: pull.baseRef,
          method: how,
          deleteBranch,
          prNumber: pull.number,
          sessionId,
          title: pull.title,
          detail: `Merges pull request #${pull.number} "${pull.title}" into ${pull.baseRef} by ${how}${deleteBranch ? `, deletes the branch ${row.branch} on GitHub,` : ''} and then removes the agent's worktree, if everything in it is in the pull request: at once when its session has no run going, else once that run ends.${keptText === '' ? '' : ` ${keptText}`}`,
        });
        const gate = await mergeGate(userId, project, pull, token);
        const answer = await gated(
          project,
          fields,
          proposerReason(reason, `The agent asks to merge pull request #${pull.number}.`),
          gate,
        );
        return keptText === '' ? answer : `${answer} ${keptText}`;
      }),

    issueRead: async ({ number }) =>
      guarded('mcp__hub__issue_read', async (fence) => {
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const issue = await githubApi.request<IssueAnswer>(
          token,
          'GET',
          `/repos/${project.slug}/issues/${number}`,
        );
        return [
          `${issue.pull_request === undefined ? 'Issue' : 'Pull request'} #${issue.number} (${issue.state ?? '?'}) by ${fence(issue.user?.login ?? 'someone')}: ${fence(issue.title ?? '')} ${fence(issue.html_url ?? '')}`,
          `Labels: ${labelNames(issue.labels) === '' ? 'none' : fence(labelNames(issue.labels))}`,
          `Body:\n${(issue.body ?? '').trim() === '' ? '(empty)' : fence((issue.body ?? '').trim())}`,
          ...(await comments(token, project.slug, number, fence)),
        ].join('\n');
      }),

    issueList: async ({ state = 'open', labels = [], limit = 30 }) =>
      guarded('mcp__hub__issue_list', async (fence) => {
        const comma = labels.find((label) => label.includes(','));
        if (comma !== undefined) {
          throw new HubToolError(
            `The label ${JSON.stringify(comma)} has a comma, which GitHub's issue filter cannot take; leave it out.`,
          );
        }
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const wanted = Math.min(Math.max(limit, 1), 100);
        const query = new URLSearchParams({
          state,
          per_page: '100',
          ...(labels.length === 0 ? {} : { labels: labels.join(',') }),
        });
        // GitHub lists pull requests among issues: pages are read until `wanted` issues are in
        const issues: Array<IssueAnswer> = [];
        for (let page = 1; page <= 10 && issues.length < wanted; page += 1) {
          query.set('page', String(page));
          const list = await githubApi.request<Array<IssueAnswer>>(
            token,
            'GET',
            `/repos/${project.slug}/issues?${query.toString()}`,
          );
          issues.push(...list.filter((issue) => issue.pull_request === undefined));
          if (list.length < 100) break;
        }
        issues.splice(wanted);
        if (issues.length === 0) {
          return `No ${state === 'all' ? '' : `${state} `}issues${labels.length === 0 ? '' : ` with labels ${labels.join(', ')}`} in ${project.slug}.`;
        }
        return [
          `${issues.length} ${state === 'all' ? '' : `${state} `}issues in ${project.slug}, newest first:`,
          ...issues.map(
            (issue) =>
              `#${issue.number} ${issue.state ?? ''} ${fence(issue.title ?? '')}${labelNames(issue.labels) === '' ? '' : ` [${fence(labelNames(issue.labels))}]`} (${issue.comments ?? 0} comments)`,
          ),
        ].join('\n');
      }),

    issueComment: async ({ number, body }) =>
      guarded('mcp__hub__issue_comment', async (fence) => {
        const project = await projectOf();
        const token = await gitTokenOf(userId);
        const made = await githubApi.request<{ html_url?: string }>(
          token,
          'POST',
          `/repos/${project.slug}/issues/${number}/comments`,
          { body: await scrubOut(body) },
        );
        return `Commented on #${number}: ${fence(made.html_url ?? '')}`;
      }),

    issueCreate: async ({ title, body, labels = [], reason }) =>
      guarded('mcp__hub__issue_create', async () => {
        const project = await projectOf();
        const cleanTitle = await scrubOut(title);
        const cleanLabels = await Promise.all(labels.map(scrubOut));
        const fields = requestFields(project, 'issueCreate', {
          name: `Open an issue in ${project.slug}: ${cleanTitle.slice(0, 120)}`,
          title: cleanTitle,
          content: await scrubOut(body),
          sessionId,
          labels: cleanLabels,
          detail: `Opens an issue in github.com/${project.slug} titled "${cleanTitle}"${cleanLabels.length === 0 ? '' : ` with the labels ${cleanLabels.join(', ')}`}.`,
        });
        return gated(project, fields, proposerReason(reason, 'The agent asks to open an issue.'));
      }),
  };
};

export const githubOps = (
  ctx: GitContext,
  limits: HubToolLimits,
): Pick<GitOps, Exclude<keyof GitOps, LocalOps | keyof GitReadOps>> => ({
  ...pullIssueOps(ctx),
  ...ciOps(ctx, limits),
  ...proofOps(ctx),
  ...pullReadOps(ctx),
  ...workflowOps(ctx),
  ...runWatchGitOps(ctx, limits, (message) => new HubToolError(message)),
});
