import { proofHolds, readFrontEndProof } from '../doorVerdict';
import type { FrontEndProof, ProofEntry } from '../doorVerdict';
import { mergeSettingLine } from './mergeSettingLine';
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
          'Drive each at this exact head with one browser_run_script call from your worktree on that commit, its steps visiting a route of each (drives made with the per-action browser tools do not count).',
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

const UNDRIVEN_LIMIT = 8;

interface ProofProject {
  userId: number;
  id: number;
  slug: string;
}

const heldProofWarning = async (
  project: ProofProject,
  token: string,
  pull: { number: number; baseRef: string; headSha: string },
  fence: Fence,
): Promise<string | null> => {
  const proof = await readFrontEndProof({
    userId: project.userId,
    projectId: project.id,
    token,
    slug: project.slug,
    baseRef: pull.baseRef,
    headSha: pull.headSha,
    prNumber: pull.number,
  });
  if (!proofHolds(proof)) return null;
  if (proof.kind !== 'judged') return `Warning: ${verdictLine(proof)}`;
  const undriven = proof.entries.filter((entry) => entry.drivenBy.length === 0);
  const named = undriven.slice(0, UNDRIVEN_LIMIT).map((entry) => fence(entry.id));
  const more = undriven.length - named.length;
  return `Warning: the front-end proof is HELD at head ${pull.headSha}: not driven: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}. The hub does not merge until each is driven at this commit (browser_run_script from your worktree; pr_proof lists the routes).`;
};

export const heldProofSuffix = async (
  project: ProofProject,
  token: string,
  pull: { number: number; baseRef: string; headSha: string; state: string; merged: boolean },
  { markedReady, fence }: { markedReady: boolean; fence: Fence },
): Promise<string> => {
  if (!markedReady || pull.merged || pull.state !== 'open') return '';
  const warning = await heldProofWarning(project, token, pull, fence);
  return warning === null ? '' : `\n${warning}`;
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
