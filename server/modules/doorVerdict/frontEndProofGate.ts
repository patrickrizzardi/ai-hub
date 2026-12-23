import type { DoorReason } from '../../../shared/validation/DoorVerdict';
import {
  entryProofs,
  gatesOnFrontEndProof,
  isProofDrive,
  undrivenEntryReasons,
} from './frontEndProof';
import type { ProofEntry } from './frontEndProof';
import { readBranchTip, readChangedFiles, readFeatureMap, readManifest } from './gather';
import { changedPaths } from './decide';
import { drivesAt } from './store';

export interface ProofGatedPull {
  userId: number;
  projectId: number;
  token: string;
  slug: string;
  baseRef: string;
  headSha: string;
  prNumber: number;
}

export type FrontEndProof =
  | { kind: 'notGated'; why: string }
  | { kind: 'unreadable'; problem: string }
  | {
      kind: 'judged';
      entries: Array<ProofEntry>;
      undriven: Array<DoorReason>;
      finishedDriveIds: Array<string>;
    };

const HOW_TO_PROVE =
  'Drive each of those paths in the hub browser at this exact head (one browser_run_script call from your worktree, on that commit, whose steps visit a route of each undriven feature; drives made with the per-action browser tools do not count); the hub merges by itself on its next pass. Do not edit feature-map.json or verification.json, or change the project setting, to get past this.';

const unreadable = (head: string, problem: string): string =>
  `The front-end proof of head ${head} could not be judged (${problem}), so the hub holds the merge and reads it again on its next pass. ${HOW_TO_PROVE}`;

export const readFrontEndProof = async (pull: ProofGatedPull): Promise<FrontEndProof> => {
  try {
    const baseSha = await readBranchTip(pull.token, pull.slug, pull.baseRef);
    const manifest = await readManifest(pull.userId, pull.projectId, baseSha);
    if (manifest.kind === 'missing') {
      return { kind: 'notGated', why: 'the project has no verification.json' };
    }
    if (manifest.kind !== 'ok') {
      return { kind: 'unreadable', problem: `verification.json is ${manifest.kind}` };
    }
    if (!gatesOnFrontEndProof(manifest.mappings)) {
      return { kind: 'notGated', why: 'the project does not gate merges on front-end proof' };
    }
    const map = await readFeatureMap(pull.userId, pull.projectId, baseSha);
    if (map.kind !== 'ok') {
      return {
        kind: 'unreadable',
        problem: map.kind === 'missing' ? 'feature-map.json is missing' : map.problem,
      };
    }
    const changed = await readChangedFiles(pull.token, pull.slug, pull.prNumber, null);
    if (!changed.complete) {
      return { kind: 'unreadable', problem: 'the changed files could not all be read' };
    }
    const finished = (
      await drivesAt(pull.userId, pull.projectId, pull.prNumber, pull.headSha)
    ).filter(isProofDrive);
    const paths = changedPaths(changed.files);
    return {
      kind: 'judged',
      entries: entryProofs(map.entries, paths, finished),
      undriven: undrivenEntryReasons(
        map.entries,
        paths,
        finished.flatMap((drive) => drive.routes.map(({ route }) => route)),
      ),
      finishedDriveIds: finished.map((drive) => drive.id),
    };
  } catch (error) {
    console.error(`Reading the front-end proof of ${pull.slug}#${pull.prNumber} failed`, error);
    return {
      kind: 'unreadable',
      problem: error instanceof Error ? error.message : 'unknown error',
    };
  }
};

export const proofHolds = (proof: FrontEndProof): boolean =>
  proof.kind === 'unreadable' || (proof.kind === 'judged' && proof.undriven.length > 0);

export const frontEndProofRefusal = async (pull: ProofGatedPull): Promise<string | null> => {
  const head = pull.headSha.slice(0, 7);
  const proof = await readFrontEndProof(pull);
  if (!proofHolds(proof)) return null;
  if (proof.kind === 'unreadable') return unreadable(head, proof.problem);
  if (proof.kind !== 'judged') return null;
  return `Front-end paths of this pull request were not driven at head ${head}: ${proof.undriven.map((reason) => reason.text).join('; ')}. ${HOW_TO_PROVE}`;
};
