import Project from '../../database/models/Project';
import type { DoorVerdictView } from '../../../shared/validation/DoorVerdict';
import { computeDoorVerdict } from '../doorVerdict/doorVerdict';
import { DoorVerdictError } from '../doorVerdict/errors';
import { refuseUnlessCiPassed, refuseUnlessProven } from './ciGate';
import { holdOfPull } from '../githubPulls';

export type AutoMergeDecision =
  { allowed: true; verdict: DoorVerdictView } | { allowed: false; why: string; hubMerges: boolean };

const waits = (why: string, hubMerges = false): AutoMergeDecision => ({
  allowed: false,
  why,
  hubMerges,
});

const verdictOrWhy = async (
  userId: number,
  projectId: number,
  prNumber: number,
): Promise<DoorVerdictView | string> => {
  try {
    return await computeDoorVerdict(userId, projectId, prNumber);
  } catch (error) {
    if (!(error instanceof DoorVerdictError)) {
      console.error(`Computing the verdict of pull request ${prNumber} for the gate failed`, error);
      return 'its verdict could not be computed: an unexpected error';
    }
    return `its verdict could not be computed: ${error.message}`;
  }
};

export const autoMergeDecision = async (pull: {
  userId: number;
  projectId: number;
  prNumber: number;
  headSha: string;
  baseRef: string;
  draft: boolean;
}): Promise<AutoMergeDecision> => {
  const project = await Project.findOne({
    where: { id: pull.projectId, userId: pull.userId },
    attributes: ['gitApprovals'],
  });
  if (project === null) return waits('the project is gone');
  if (project.gitApprovals.merge !== 'gated') {
    return waits(`the project's merge switch is ${project.gitApprovals.merge}, not gated`);
  }
  if (pull.draft) return waits('it is a draft: a draft is not done yet', true);
  const verdict = await verdictOrWhy(pull.userId, pull.projectId, pull.prNumber);
  if (typeof verdict === 'string') return waits(verdict);
  if (verdict.headSha !== pull.headSha) {
    return waits(
      `its verdict is for head ${verdict.headSha.slice(0, 7)}, not the ${pull.headSha.slice(0, 7)} being merged`,
    );
  }
  if (verdict.baseRef !== pull.baseRef) {
    return waits(
      `its verdict was judged against base ${verdict.baseRef ?? 'unrecorded'}, not the ${pull.baseRef} being merged into`,
    );
  }
  if (verdict.verdict !== 'wouldAutoMerge') {
    return waits(
      `its verdict is ${verdict.verdict}: ${verdict.reasons.map((reason) => reason.text).join('; ')}`,
      verdict.verdict === 'notReady',
    );
  }
  return { allowed: true, verdict };
};

export type MergeGate = { autoMerge: true } | { waitNote: string } | { hubMerges: string };

export const mergeGate = async (
  userId: number,
  project: { id: number; slug: string; gitApprovals: { merge: string } },
  pull: { number: number; headSha: string; baseRef: string; draft: boolean },
  token: string,
): Promise<MergeGate | undefined> => {
  if (project.gitApprovals.merge === 'never') {
    await refuseUnlessCiPassed({
      userId,
      projectId: project.id,
      token,
      slug: project.slug,
      baseRef: pull.baseRef,
      headSha: pull.headSha,
    });
    await refuseUnlessProven({
      userId,
      projectId: project.id,
      token,
      slug: project.slug,
      baseRef: pull.baseRef,
      headSha: pull.headSha,
      prNumber: pull.number,
    });
    return undefined;
  }
  if (project.gitApprovals.merge !== 'gated') return undefined;
  const decision = await autoMergeDecision({
    userId,
    projectId: project.id,
    prNumber: pull.number,
    headSha: pull.headSha,
    baseRef: pull.baseRef,
    draft: pull.draft,
  });
  if (decision.allowed) return { autoMerge: true };
  return decision.hubMerges
    ? {
        hubMerges: `Nothing was asked of the owner: ${decision.why}. The hub merges pull request #${pull.number} by itself once the project is ready and the pull request is out of draft and judged wouldAutoMerge; one that needs the owner is then filed for him. Take a draft out of draft with pr_update readyForReview when its work is done.`,
      }
    : { waitNote: `The hub's auto-merge gate did not apply: ${decision.why}.` };
};

export const heldNote = async (
  userId: number,
  projectId: number,
  pull: { number: number; headSha: string; state: string; merged: boolean },
  fence: (untrusted: string) => string,
): Promise<Array<string>> => {
  if (pull.state !== 'open' || pull.merged) return [];
  const hold = await holdOfPull(userId, projectId, pull);
  if (hold === null) return [];
  return [
    `Auto-merge: the hub is holding this pull request at its current head (as of its sweep at ${hold.recordedAt.toISOString()}): ${fence(hold.reason)}`,
  ];
};
