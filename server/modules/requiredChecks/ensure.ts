import { readBranchTip, readManifest } from '../doorVerdict/gather';
import { mappedChecks } from '../doorVerdict/manifest';
import { repoInfo } from '../worktrees/github';
import { setRequiredChecks } from './githubWrite';
import { lastAttempt, recordAttempt } from './store';
import type { RequiredChecksAttempt } from './store';

export type EnsureResult =
  | { kind: 'noManifest' }
  | { kind: 'unusableManifest'; problem: string }
  | { kind: 'alreadyDone' }
  | { kind: 'tried'; attempt: RequiredChecksAttempt };

const sameNames = (first: ReadonlyArray<string>, second: ReadonlyArray<string>): boolean =>
  first.length === second.length && first.every((name, index) => name === second[index]);

export const ensureRequiredChecks = async (
  userId: number,
  project: { id: number; slug: string },
  token: string,
): Promise<EnsureResult> => {
  const { defaultBranch } = await repoInfo(token, project.slug);
  const tip = await readBranchTip(token, project.slug, defaultBranch);
  const manifest = await readManifest(userId, project.id, tip);
  if (manifest.kind === 'missing') return { kind: 'noManifest' };
  if (manifest.kind !== 'ok') return { kind: 'unusableManifest', problem: manifest.problem };
  const names = mappedChecks(manifest.mappings).toSorted();
  if (names.length === 0) return { kind: 'noManifest' };
  const before = await lastAttempt(userId, project.id);
  if (before !== null && before.branch === defaultBranch && sameNames(before.checkNames, names)) {
    return { kind: 'alreadyDone' };
  }
  const result = await setRequiredChecks(token, project.slug, defaultBranch, names);
  const attempt: RequiredChecksAttempt = {
    branch: defaultBranch,
    checkNames: names,
    outcome: result.kind,
    detail: result.kind === 'set' ? `set through ${result.how} and read back` : result.detail,
  };
  await recordAttempt(userId, project.id, attempt);
  return { kind: 'tried', attempt };
};
