import Project from '../../database/models/Project';
import type { DoorVerdictView } from '../../../shared/validation/DoorVerdict';
import { computeDoorVerdict } from '../doorVerdict/doorVerdict';
import { DoorVerdictError } from '../doorVerdict/errors';

/*
 * The auto-merge gate of pr_merge (sessions/hubGitHub.ts): whether the hub lets a pull request merge
 * without the owner's approval. Only when the project's merge switch (gitApprovals.merge) is 'gated'
 * and a verdict computed now, for the head the merge names, is wouldAutoMerge. Every other case, a
 * verdict that could not be computed included, answers why the owner must approve; the caller then
 * asks the owner exactly as before. The verdict is recomputed here, never read from the store, so
 * CI, drives and branch protection are as GitHub has them at this moment; the merge itself still
 * names the head commit, so a push after this check is refused when the merge runs.
 */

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
    if (!(error instanceof DoorVerdictError)) throw error;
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

/*
 * What pr_merge hands the gated action (sessions/hubGitContext.ts): `{ autoMerge: true }` when the
 * gate lets the merge through, the note saying why it did not apply when the owner must approve,
 * nothing when the project's merge switch is not 'gated' (always: the owner approves, never: it
 * runs at once, whatever a verdict says).
 */
export type MergeGate = { autoMerge: true } | { waitNote: string };

export const mergeGate = async (
  userId: number,
  project: { id: number; gitApprovals: { merge: string } },
  pull: { number: number; headSha: string },
): Promise<MergeGate | undefined> => {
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
