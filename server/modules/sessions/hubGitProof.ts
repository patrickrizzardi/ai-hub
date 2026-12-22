import { proofHolds, readFrontEndProof } from '../doorVerdict';
import type { FrontEndProof, ProofEntry } from '../doorVerdict';
import { mergeSettingLine } from '../autoMerge';
import { gitTokenOf } from '../worktrees';
import type { MergeApproval } from '../../../shared/validation/Project';
import type { Fence, GitContext } from './hubGitContext';

const entryLine = (entry: ProofEntry, fence: Fence): string => {
  const state =
    entry.drivenBy.length === 0 ? 'UNDRIVEN' : `driven by drive ${entry.drivenBy.join(', ')}`;
  const anyOf =
    entry.anyOf === null
      ? []
      : [
          `    shared-only change: driving any one of ${entry.anyOf.map(fence).join(', ')} is enough`,
        ];
  return [
    `- ${fence(entry.id)} (${fence(entry.title)}): ${state}`,
    ...anyOf,
    `    routes: ${entry.routes.map(fence).join(', ') || '(none)'}`,
    `    changed files: ${entry.files.map(fence).join(', ')}`,
  ].join('\n');
};

const verdictLine = (proof: FrontEndProof): string => {
  if (proof.kind === 'notGated') return `CLEAR: ${proof.why}, so no feature needs a drive.`;
  if (proof.kind === 'unreadable') {
    return `HELD: the proof could not be judged (${proof.problem}); the hub holds the merge and reads it again on its next pass.`;
  }
  return proofHolds(proof)
    ? `HELD: ${proof.undriven.length} touched feature${proof.undriven.length === 1 ? ' was' : 's were'} not driven at this head.`
    : 'CLEAR: every touched feature was driven at this head.';
};

const proofText = (
  pull: { number: number; headSha: string },
  proof: FrontEndProof,
  fence: Fence,
  merge: MergeApproval,
): string => {
  const head = [
    `Front-end proof of pull request #${pull.number} at head ${pull.headSha}`,
    mergeSettingLine(merge),
    verdictLine(proof),
  ];
  if (proof.kind !== 'judged') return head.join('\n');
  const undriven = proof.entries.filter((entry) => entry.drivenBy.length === 0);
  return [
    ...head,
    `Finished drives at this head: ${proof.finishedDriveIds.length === 0 ? 'none' : proof.finishedDriveIds.join(', ')}`,
    `Touched feature-map entries: ${proof.entries.length} (${proof.entries.length - undriven.length} driven, ${undriven.length} undriven)`,
    ...(undriven.length === 0
      ? []
      : [
          'Undriven:',
          ...undriven.map((entry) => entryLine(entry, fence)),
          'Drive each at this exact head with one browser_run_script call giving prNumber and headSha, its steps visiting a route of each (drives made with the per-action browser tools do not count).',
        ]),
    ...(proof.entries.length === undriven.length
      ? []
      : [
          'Driven:',
          ...proof.entries
            .filter((entry) => entry.drivenBy.length > 0)
            .map((entry) => entryLine(entry, fence)),
        ]),
  ].join('\n');
};

interface PullChoice {
  branch?: string | undefined;
  base?: string | undefined;
}

export const proofOps = (ctx: GitContext): { prProof: (input: PullChoice) => Promise<string> } => {
  const { userId, guarded, targetOf, pullOrRefuse } = ctx;
  return {
    prProof: async ({ branch, base }) =>
      guarded('mcp__hub__pr_proof', async (fence) => {
        const target = await targetOf(branch);
        const { project } = target;
        const token = await gitTokenOf(userId);
        const pull = await pullOrRefuse(token, target, { base, fence });
        const proof = await readFrontEndProof({
          userId: project.userId,
          projectId: project.id,
          token,
          slug: project.slug,
          baseRef: pull.baseRef,
          headSha: pull.headSha,
          prNumber: pull.number,
        });
        return proofText(pull, proof, fence, project.gitApprovals.merge);
      }),
  };
};
