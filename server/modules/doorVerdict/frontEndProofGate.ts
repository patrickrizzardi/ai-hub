import { gatesOnFrontEndProof, undrivenEntryReasons } from './frontEndProof';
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

const HOW_TO_PROVE =
  'Drive each of those paths in the hub browser at this exact head (browser_start_drive with prNumber and headSha, visit a route of each undriven feature, then finish the drive); the hub merges by itself on its next pass. Do not edit feature-map.json or verification.json, or change the project setting, to get past this.';

const unreadable = (head: string, problem: string): string =>
  `The front-end proof of head ${head} could not be judged (${problem}), so the hub holds the merge and reads it again on its next pass. ${HOW_TO_PROVE}`;

export const frontEndProofRefusal = async (pull: ProofGatedPull): Promise<string | null> => {
  const head = pull.headSha.slice(0, 7);
  try {
    const baseSha = await readBranchTip(pull.token, pull.slug, pull.baseRef);
    const manifest = await readManifest(pull.userId, pull.projectId, baseSha);
    if (manifest.kind === 'missing') return null;
    if (manifest.kind !== 'ok') return unreadable(head, `verification.json is ${manifest.kind}`);
    if (!gatesOnFrontEndProof(manifest.mappings)) return null;
    const map = await readFeatureMap(pull.userId, pull.projectId, baseSha);
    if (map.kind !== 'ok') {
      return unreadable(head, map.kind === 'missing' ? 'feature-map.json is missing' : map.problem);
    }
    const changed = await readChangedFiles(pull.token, pull.slug, pull.prNumber, null);
    if (!changed.complete) return unreadable(head, 'the changed files could not all be read');
    const drives = await drivesAt(pull.userId, pull.projectId, pull.prNumber, pull.headSha);
    const undriven = undrivenEntryReasons(
      map.entries,
      changedPaths(changed.files),
      drives
        .filter((drive) => drive.status === 'finished')
        .flatMap((drive) => drive.routes.map(({ route }) => route)),
    );
    if (undriven.length === 0) return null;
    return `Front-end paths of this pull request were not driven at head ${head}: ${undriven.map((reason) => reason.text).join('; ')}. ${HOW_TO_PROVE}`;
  } catch (error) {
    console.error(`Reading the front-end proof of ${pull.slug}#${pull.prNumber} failed`, error);
    return unreadable(head, error instanceof Error ? error.message : 'unknown error');
  }
};
