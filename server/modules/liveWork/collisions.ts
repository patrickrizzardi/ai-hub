import type { ChangedFile, Collision } from '../../../shared/validation/LiveWork';
import { anyRangeIntersects, normalizeRanges } from './ranges';

/*
 * The files changed in two or more of a project's worktrees (LiveWork.ts Collision). Pure: it reads
 * the worktrees' changed files and nothing else.
 */

// What the math needs of a changed file: the contract's, and whether git called it binary (which
// the contract's counts and ranges cannot say, since a binary file has neither).
export type CollidingFile = ChangedFile & { binary: boolean };

export interface WorktreeFiles {
  worktreeId: number;
  files: ReadonlyArray<CollidingFile>;
}

/*
 * Whether two worktrees' versions of the same path overlap. `sameLines` when either side added the
 * path (a path absent from the base that two worktrees both touch is an add/add conflict) or changed
 * it as a binary (git cannot merge one), else when their base ranges share a line.
 */
const touchSameLines = (a: CollidingFile, b: CollidingFile): boolean =>
  a.status === 'added' ||
  b.status === 'added' ||
  a.binary ||
  b.binary ||
  anyRangeIntersects(normalizeRanges(a.baseRanges), normalizeRanges(b.baseRanges));

/*
 * Every path changed in at least two worktrees, sorted by path, its worktree ids ascending, and
 * `sameLines` when any two of those worktrees overlap (touchSameLines). Time O(F + sum over paths
 * of k^2 * r log r) for F files in all, k worktrees on a path and r ranges per file; k is the
 * number of worktrees (about 10), so a path costs one pass over its ranges per pair. Memory O(F).
 */
export const collisionsOf = (worktrees: ReadonlyArray<WorktreeFiles>): Array<Collision> => {
  const byPath = new Map<string, Array<{ worktreeId: number; file: CollidingFile }>>();
  for (const { worktreeId, files } of worktrees) {
    for (const file of files) {
      const touching = byPath.get(file.path) ?? [];
      byPath.set(file.path, touching);
      touching.push({ worktreeId, file });
    }
  }
  const collisions: Array<Collision> = [];
  for (const [path, touching] of byPath) {
    if (touching.length < 2) continue;
    let overlap: Collision['overlap'] = 'differentLines';
    for (let i = 0; i < touching.length && overlap === 'differentLines'; i += 1) {
      for (let j = i + 1; j < touching.length; j += 1) {
        const first = touching[i];
        const second = touching[j];
        if (
          first !== undefined &&
          second !== undefined &&
          touchSameLines(first.file, second.file)
        ) {
          overlap = 'sameLines';
          break;
        }
      }
    }
    collisions.push({
      path,
      worktreeIds: touching.map((entry) => entry.worktreeId).sort((a, b) => a - b),
      overlap,
    });
  }
  return collisions.sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));
};
