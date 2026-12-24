import type Worktree from '../../database/models/Worktree';
import type { DoorVerdictKind, DoorVerdictView } from '../../../shared/validation/DoorVerdict';
import type { GitChangeFields } from '../../../shared/validation/LibraryChange';
import { shortSha } from '../git/git';
import { GithubError } from '../github/client';
import { proposeChange } from '../library/changes';
import type { ListedPull } from '../pullList/githubPulls';
import { moveSession, sendHubMessage } from '../sessions/dispatch';
import { gitOutcome } from '../sessions/hubGit';
import { sessionsOfPulls } from '../sessionPulls/store';
import { frontEndProofRefusal } from '../doorVerdict';
import type { FinishedDriveEnd, StoredVerdictState } from '../doorVerdict';
import { refreshVerdict } from '../doorVerdict/refresh';
import { lastFinishedDriveEnds, storedVerdicts, verdictStatesByPull } from '../doorVerdict/store';
import { verdictIsStale } from '../doorVerdict/staleness';
import { WorktreeError } from '../worktrees/errors';
import { readPull, repoInfo } from '../worktrees/github';
import { requestFields, runGitAction } from '../worktrees/gated';
import type { GitProject } from '../worktrees/project';
import { liveWorktreeOnBranch } from '../worktrees/store';
import { autoMergeDecision } from './autoMerge';
import { replaceProjectHolds, setPullHold } from '../githubPulls';
import type { PullHold } from '../githubPulls';
import { ciRefusalOf } from './ciGate';
import { withdrawForEndedPulls } from './endedPulls';
import { pendingMergeRequests, rejectedMergeCommits, withdrawMergeRequests } from './mergeRequests';
import { withPullLock } from './pullLock';

const lastProblems = new Map<string, string>();

const noteProblem = (key: string, problem: string | null): void => {
  if (problem === null) {
    lastProblems.delete(key);
  } else if (lastProblems.get(key) !== problem) {
    lastProblems.set(key, problem);
    console.warn(problem);
  }
};

const refusedHeads = new Map<string, { headSha: string; reason: string }>();

const refusedByGithub = (error: unknown): boolean =>
  error instanceof GithubError &&
  (error.kind === 'refused' || error.kind === 'permission' || error.kind === 'notFound');

const stopsUser = (error: unknown): boolean =>
  error instanceof GithubError && (error.kind === 'rateLimited' || error.kind === 'auth');

interface Pass {
  project: GitProject;
  token: string;
  openedBy: Map<number, string>;
  now: Date;
  holds: Map<number, PullHold>;
}

const holdPull = (pass: Pass, pull: ListedPull, reason: string): void => {
  pass.holds.set(pull.number, { headSha: pull.headSha, reason, recordedAt: pass.now });
};

const refusedReason = (error: GithubError): string =>
  `GitHub refused the merge call at this head (${error.message}). The hub does not try this head again; push a new commit to make it try again.`;

const requestOf = async (
  { project, token, openedBy }: Pass,
  pull: ListedPull,
  detail: (base: string, how: string) => string,
): Promise<{
  fields: GitChangeFields;
  worktree: Worktree | null;
  sessionId: string | null;
  movedOn: boolean;
}> => {
  const [info, full, worktree] = await Promise.all([
    repoInfo(token, project.slug),
    readPull(token, project.slug, pull.number),
    liveWorktreeOnBranch(project.userId, project.id, pull.headRef),
  ]);
  const [how] = info.mergeMethods;
  if (how === undefined) throw new WorktreeError(`${project.slug} allows no merge method.`);
  const usable = worktree !== null && worktree.removalReason === null ? worktree : null;
  const sameRepository = pull.headRepoSlug === project.slug;
  const fields = requestFields(project, 'prMerge', {
    name: `Merge pull request #${pull.number} (${pull.headRef} into ${pull.baseRef}) in ${project.slug}`,
    worktreeId: usable?.id ?? null,
    branch: pull.headRef,
    commit: pull.headSha,
    base: pull.baseRef,
    method: how,
    deleteBranch: sameRepository,
    prNumber: pull.number,
    sessionId: usable?.sessionId ?? null,
    title: full.title,
    detail: detail(pull.baseRef, how),
  });
  return {
    fields,
    worktree: usable,
    sessionId: usable?.sessionId ?? openedBy.get(pull.number) ?? null,
    movedOn:
      full.state !== 'open' ||
      full.merged ||
      full.draft ||
      full.headSha !== pull.headSha ||
      full.baseRef !== pull.baseRef,
  };
};

const withdrawMovedOn = async (project: GitProject, pull: ListedPull): Promise<void> => {
  const pending = await pendingMergeRequests(project.userId, project.id, pull.number);
  await withdrawMergeRequests(
    project.userId,
    pending.filter((request) => request.commit !== pull.headSha).map(({ id }) => id),
    `Pull request #${pull.number} moved on from the head this was asked for, and its verdict at ${shortSha(pull.headSha)} is notReady.`,
  );
};

const tellSession = async (
  userId: number,
  sessionId: string | null,
  merged: { fields: GitChangeFields; pull: ListedPull; whyNoApproval: string },
): Promise<void> => {
  const { fields, pull, whyNoApproval } = merged;
  if (sessionId === null) return;
  const { done, moved } = await gitOutcome(userId, fields, pull.number);
  const text = `The hub merged pull request #${pull.number} by itself: ${whyNoApproval}, so it needed no approval. ${done}`;
  if (moved) moveSession(userId, sessionId, text);
  else await sendHubMessage(userId, sessionId, text, null);
};

const mergeByHub = async (pass: Pass, pull: ListedPull): Promise<void> => {
  const { project } = pass;
  const decision = await autoMergeDecision({
    userId: project.userId,
    projectId: project.id,
    prNumber: pull.number,
    headSha: pull.headSha,
    baseRef: pull.baseRef,
    draft: pull.draft,
  });
  if (!decision.allowed) {
    holdPull(pass, pull, decision.why);
    noteProblem(
      `${project.id}:${pull.number}`,
      `The hub did not merge pull request #${pull.number} of project ${project.id}: ${decision.why}`,
    );
    return;
  }
  const { fields, worktree, sessionId, movedOn } = await requestOf(
    pass,
    pull,
    (base, how) =>
      `The hub merges pull request #${pull.number} "${pull.headRef}" into ${base} by ${how}: its verdict at ${shortSha(pull.headSha)} is wouldAutoMerge.`,
  );
  if (movedOn) return;
  const key = `${project.id}:${pull.number}`;
  try {
    await runGitAction(project.userId, fields);
  } catch (error) {
    if (error instanceof GithubError && refusedByGithub(error)) {
      refusedHeads.set(key, { headSha: pull.headSha, reason: refusedReason(error) });
    }
    throw error;
  }
  refusedHeads.delete(key);
  noteProblem(key, null);
  console.log(
    `The hub merged pull request #${pull.number} of project ${project.id} at ${shortSha(pull.headSha)}: wouldAutoMerge`,
  );
  const pending = await pendingMergeRequests(project.userId, project.id, pull.number);
  await withdrawMergeRequests(
    project.userId,
    pending.map(({ id }) => id),
    `The hub merged pull request #${pull.number} by itself: its verdict at ${shortSha(pull.headSha)} was wouldAutoMerge.`,
  );
  await tellSession(project.userId, worktree?.sessionId ?? sessionId, {
    fields,
    pull,
    whyNoApproval: `its verdict at ${shortSha(pull.headSha)} was wouldAutoMerge`,
  });
};

const mergeNeverAsk = async (pass: Pass, pull: ListedPull): Promise<void> => {
  const { project, token } = pass;
  const key = `${project.id}:${pull.number}`;
  const refused = refusedHeads.get(key);
  if (refused?.headSha === pull.headSha) {
    holdPull(pass, pull, refused.reason);
    return;
  }
  const refusal = await ciRefusalOf({
    userId: project.userId,
    projectId: project.id,
    token,
    slug: project.slug,
    baseRef: pull.baseRef,
    headSha: pull.headSha,
  });
  const unproven =
    refusal ??
    (await frontEndProofRefusal({
      userId: project.userId,
      projectId: project.id,
      token,
      slug: project.slug,
      baseRef: pull.baseRef,
      headSha: pull.headSha,
      prNumber: pull.number,
    }));
  if (unproven !== null) {
    holdPull(pass, pull, unproven);
    noteProblem(
      key,
      `The hub did not merge pull request #${pull.number} of project ${project.id}: ${unproven}`,
    );
    return;
  }
  const { fields, worktree, sessionId, movedOn } = await requestOf(
    pass,
    pull,
    (base, how) =>
      `The hub merges pull request #${pull.number} "${pull.headRef}" into ${base} by ${how}: the project's merge setting is 'never ask', every check passed and every front-end path it touches was driven on ${shortSha(pull.headSha)}.`,
  );
  if (movedOn) return;
  try {
    await runGitAction(project.userId, fields);
  } catch (error) {
    if (error instanceof GithubError && refusedByGithub(error)) {
      refusedHeads.set(key, { headSha: pull.headSha, reason: refusedReason(error) });
    }
    throw error;
  }
  refusedHeads.delete(key);
  noteProblem(key, null);
  console.log(
    `The hub merged pull request #${pull.number} of project ${project.id} at ${shortSha(pull.headSha)}: never ask, CI passed`,
  );
  await tellSession(project.userId, worktree?.sessionId ?? sessionId, {
    fields,
    pull,
    whyNoApproval: `the project's merge setting is 'never ask' and every check passed on ${shortSha(pull.headSha)}`,
  });
};

const withdrawWaiting = async (
  project: GitProject,
  pull: ListedPull,
  verdictKind: DoorVerdictKind,
): Promise<void> => {
  const pending = await pendingMergeRequests(project.userId, project.id, pull.number);
  await withdrawMergeRequests(
    project.userId,
    pending.map(({ id }) => id),
    `Pull request #${pull.number}'s verdict at ${shortSha(pull.headSha)} is ${verdictKind}: it waits for new proof or checks, and nothing here needs your decision.`,
  );
};

const askOwner = async (
  pass: Pass,
  pull: ListedPull,
  verdict: { kind: DoorVerdictKind; reasons: ReadonlyArray<{ text: string }> },
): Promise<void> => {
  const { project } = pass;
  const pending = await pendingMergeRequests(project.userId, project.id, pull.number);
  if (pending.some((request) => request.commit === pull.headSha)) return;
  const rejected = await rejectedMergeCommits(project.userId, project.id, pull.number);
  if (rejected.includes(pull.headSha)) return;
  const why = verdict.reasons.map((reason) => reason.text).join('; ');
  const { fields, movedOn } = await requestOf(
    pass,
    pull,
    (base, how) =>
      `Merges pull request #${pull.number} "${pull.headRef}" into ${base} by ${how}. The hub did not merge it by itself: its verdict at ${shortSha(pull.headSha)} is ${verdict.kind}${why === '' ? '' : ` (${why})`}.`,
  );
  if (movedOn) return;
  await proposeChange(
    { userId: project.userId, agentId: null, sessionId: null },
    {
      kind: 'git',
      targetId: null,
      reason: `The hub asks to merge pull request #${pull.number}: its verdict at ${shortSha(pull.headSha)} is ${verdict.kind}, which needs your approval.`,
      fields,
    },
  );
};

const verdictsAtHead = async (
  project: GitProject,
  pulls: ReadonlyArray<ListedPull>,
): Promise<Map<number, DoorVerdictView>> => {
  const found = new Map<number, DoorVerdictView>();
  for (const pull of pulls) {
    const verdict = (await storedVerdicts(project.userId, project.id, pull.number)).find(
      ({ headSha }) => headSha === pull.headSha,
    );
    if (verdict !== undefined) found.set(pull.number, verdict);
  }
  return found;
};

const refreshOrStop = async (project: GitProject, pull: ListedPull): Promise<void> => {
  const result = await refreshVerdict(project.userId, project.id, pull.number);
  if (!result.ok && stopsUser(result.error)) throw result.error;
};

const rejudgeNotReady = async (
  project: GitProject,
  pulls: ReadonlyArray<ListedPull>,
  verdicts: Map<number, DoorVerdictView>,
): Promise<boolean> => {
  const notReady = pulls.filter((pull) => verdicts.get(pull.number)?.verdict === 'notReady');
  const [canary] = notReady.toSorted(
    (first, second) =>
      Date.parse(verdicts.get(first.number)?.computedAt ?? '') -
      Date.parse(verdicts.get(second.number)?.computedAt ?? ''),
  );
  if (canary === undefined) return false;
  await refreshOrStop(project, canary);
  const [again] = (await verdictsAtHead(project, [canary])).values();
  if (again === undefined || again.verdict === 'notReady') return false;
  for (const pull of notReady) if (pull !== canary) await refreshOrStop(project, pull);
  return true;
};

const forgetClosedRefusals = (project: GitProject, pulls: ReadonlyArray<ListedPull>): void => {
  const open = new Set(pulls.map(({ number }) => `${project.id}:${number}`));
  for (const key of refusedHeads.keys()) {
    if (key.startsWith(`${project.id}:`) && !open.has(key)) refusedHeads.delete(key);
  }
};

const reportReleaseFailure = (pass: Pass, pull: ListedPull, error: unknown): void => {
  const { project } = pass;
  if (stopsUser(error)) throw error;
  const problem = error instanceof Error ? error.message : String(error);
  holdPull(pass, pull, `the hub could not release it: ${problem}`);
  noteProblem(
    `${project.id}:${pull.number}`,
    `The hub could not release pull request #${pull.number} of project ${project.id}: ${problem}`,
  );
  if (!(error instanceof WorktreeError || error instanceof GithubError)) console.error(error);
};

const releaseNeverAskPullWhileLocked = async (pass: Pass, pull: ListedPull): Promise<void> => {
  try {
    await mergeNeverAsk(pass, pull);
  } catch (error) {
    reportReleaseFailure(pass, pull, error);
  }
};

const releaseNeverAsk = async (
  pass: Pass,
  pulls: ReadonlyArray<ListedPull>,
  waiting: ReadonlyArray<ListedPull>,
): Promise<void> => {
  const { project } = pass;
  forgetClosedRefusals(project, pulls);
  for (const pull of waiting) {
    await withPullLock(project.id, pull.number, async () =>
      releaseNeverAskPullWhileLocked(pass, pull),
    );
  }
};

interface GatedInputs {
  verdict: DoorVerdictView | undefined;
  states: ReadonlyArray<StoredVerdictState>;
  driveEnds: ReadonlyArray<FinishedDriveEnd>;
}

const releaseGatedPullWhileLocked = async (
  pass: Pass,
  pull: ListedPull,
  { verdict, states, driveEnds }: GatedInputs,
): Promise<void> => {
  const { project, now } = pass;
  if (verdict === undefined) return;
  try {
    if (verdict.verdict === 'notReady') {
      await withdrawMovedOn(project, pull);
      return;
    }
    if (verdict.verdict === 'noProof') {
      holdPull(
        pass,
        pull,
        `its verdict is noProof: ${verdict.reasons.map((reason) => reason.text).join('; ')}`,
      );
      await withdrawWaiting(project, pull, verdict.verdict);
      return;
    }
    if (verdictIsStale(pull, states, now, driveEnds)) return;
    if (verdict.verdict === 'wouldAutoMerge') {
      const refused = refusedHeads.get(`${project.id}:${pull.number}`);
      if (refused?.headSha === pull.headSha) {
        holdPull(pass, pull, refused.reason);
        return;
      }
      await mergeByHub(pass, pull);
    } else await askOwner(pass, pull, { kind: verdict.verdict, reasons: verdict.reasons });
  } catch (error) {
    reportReleaseFailure(pass, pull, error);
  }
};

const releaseGated = async (
  pass: Pass,
  pulls: ReadonlyArray<ListedPull>,
  waiting: ReadonlyArray<ListedPull>,
): Promise<void> => {
  const { project } = pass;
  if (waiting.length === 0) return;
  let verdicts = await verdictsAtHead(project, waiting);
  if (await rejudgeNotReady(project, waiting, verdicts)) {
    verdicts = await verdictsAtHead(project, waiting);
  }
  const states = await verdictStatesByPull(
    project.userId,
    project.id,
    waiting.map(({ number }) => number),
  );
  const driveEnds = await lastFinishedDriveEnds(project.userId, project.id, waiting);
  forgetClosedRefusals(project, pulls);
  for (const pull of waiting) {
    await withPullLock(project.id, pull.number, async () =>
      releaseGatedPullWhileLocked(pass, pull, {
        verdict: verdicts.get(pull.number),
        states: states.get(pull.number) ?? [],
        driveEnds: driveEnds.get(pull.number) ?? [],
      }),
    );
  }
};

export const releasePullWhileLocked = async (
  project: GitProject,
  token: string,
  pull: ListedPull,
  now: Date,
): Promise<void> => {
  const { merge } = project.gitApprovals;
  if (pull.draft || (merge !== 'gated' && merge !== 'never')) return;
  const openedBy = await sessionsOfPulls(project.userId, project.id, [pull.number]);
  if (!openedBy.has(pull.number)) return;
  const pass: Pass = { project, token, openedBy, now, holds: new Map() };
  if (merge === 'never') {
    await releaseNeverAskPullWhileLocked(pass, pull);
  } else {
    const [verdict] = (await storedVerdicts(project.userId, project.id, pull.number)).filter(
      ({ headSha }) => headSha === pull.headSha,
    );
    const states = await verdictStatesByPull(project.userId, project.id, [pull.number]);
    const driveEnds = await lastFinishedDriveEnds(project.userId, project.id, [pull]);
    await releaseGatedPullWhileLocked(pass, pull, {
      verdict,
      states: states.get(pull.number) ?? [],
      driveEnds: driveEnds.get(pull.number) ?? [],
    });
  }
  await setPullHold(project.userId, project.id, pull.number, pass.holds.get(pull.number) ?? null);
};

export const releaseWaitingPulls = async (
  project: GitProject,
  token: string,
  pulls: ReadonlyArray<ListedPull>,
  now: Date,
): Promise<void> => {
  await withdrawForEndedPulls({ project, token, now }, pulls, (prNumber, error) => {
    if (stopsUser(error)) throw error;
    const problem = error instanceof Error ? error.message : String(error);
    noteProblem(
      `${project.id}:${prNumber}`,
      `The hub could not tell whether pull request #${prNumber} of project ${project.id} ended on GitHub: ${problem}`,
    );
    if (!(error instanceof GithubError)) console.error(error);
  });
  const { merge } = project.gitApprovals;
  if (merge !== 'gated' && merge !== 'never') {
    await replaceProjectHolds(project.userId, project.id, new Map());
    return;
  }
  const openedBy = await sessionsOfPulls(
    project.userId,
    project.id,
    pulls.map(({ number }) => number),
  );
  const pass: Pass = { project, token, openedBy, now, holds: new Map() };
  for (const pull of pulls) {
    if (pull.draft || openedBy.has(pull.number)) continue;
    holdPull(
      pass,
      pull,
      'no hub session opened it (the hub records a pull request when pr_create opens it), so the hub never merges it by itself: it waits for someone to merge it by hand.',
    );
  }
  const waiting = pulls.filter((pull) => !pull.draft && openedBy.has(pull.number));
  if (merge === 'never') {
    await releaseNeverAsk(pass, pulls, waiting);
  } else {
    await releaseGated(pass, pulls, waiting);
  }
  await replaceProjectHolds(project.userId, project.id, pass.holds);
};
