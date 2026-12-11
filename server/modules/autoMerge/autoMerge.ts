import Project from '../../database/models/Project';
import type { DoorVerdictView } from '../../../shared/validation/DoorVerdict';
import { computeDoorVerdict } from '../doorVerdict/doorVerdict';
import { DoorVerdictError } from '../doorVerdict/errors';
import { refuseUnlessCiPassed } from './ciGate';

export type AutoMergeDecision =
  { allowed: true; verdict: DoorVerdictView } | { allowed: false; why: string };

const waits = (why: string): AutoMergeDecision => ({ allowed: false, why });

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
}): Promise<AutoMergeDecision> => {
  const project = await Project.findOne({
    where: { id: pull.projectId, userId: pull.userId },
    attributes: ['gitApprovals'],
  });
  if (project === null) return waits('the project is gone');
  if (project.gitApprovals.merge !== 'gated') {
    return waits(`the project's merge switch is ${project.gitApprovals.merge}, not gated`);
  }
  const verdict = await verdictOrWhy(pull.userId, pull.projectId, pull.prNumber);
  if (typeof verdict === 'string') return waits(verdict);
  if (verdict.headSha !== pull.headSha) {
    return waits(
      `its verdict is for head ${verdict.headSha.slice(0, 7)}, not the ${pull.headSha.slice(0, 7)} being merged`,
    );
  }
  if (verdict.verdict !== 'wouldAutoMerge') {
    return waits(
      `its verdict is ${verdict.verdict}: ${verdict.reasons.map((reason) => reason.text).join('; ')}`,
    );
  }
  return { allowed: true, verdict };
};

export type MergeGate = { autoMerge: true } | { waitNote: string };

export const mergeGate = async (
  userId: number,
  project: { id: number; slug: string; gitApprovals: { merge: string } },
  pull: { number: number; headSha: string; baseRef: string },
  token: string,
): Promise<MergeGate | undefined> => {
  if (project.gitApprovals.merge === 'never') {
    await refuseUnlessCiPassed({
      token,
      slug: project.slug,
      baseRef: pull.baseRef,
      headSha: pull.headSha,
    });
    return undefined;
  }
  if (project.gitApprovals.merge !== 'gated') return undefined;
  const decision = await autoMergeDecision({
    userId,
    projectId: project.id,
    prNumber: pull.number,
    headSha: pull.headSha,
  });
  return decision.allowed
    ? { autoMerge: true }
    : { waitNote: `The hub's auto-merge gate did not apply: ${decision.why}.` };
};
