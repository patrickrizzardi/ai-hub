/*
 * What the rules sync does with one path (sync.ts), decided from three canonical texts (ruleFile.ts
 * canonRuleFile), each null when there is none:
 *   hub   the file the hub would write for the path's rule now (H)
 *   file  the file at the project's default branch tip, in canonical form (F)
 *   last  what the two last agreed on (L), kept per path; null before the first agreement
 *
 *   all three null               drop      nothing is known of the path any more
 *   file == last, hub == last    idle
 *   file == last, hub != last    export    only the hub changed: the hub's version is sent
 *   file != last, hub == last    import    only the repository changed: the hub takes it (a
 *                                          null file deletes the hub's rule)
 *   both changed, file == hub    adopt     the same change on both sides: last moves to it
 *   both changed, differ         conflict  the owner decides (conflicts.ts)
 *
 * A new hub rule has no last; a new file with no record has no hub text. O(1).
 */

export type Outcome = 'drop' | 'idle' | 'export' | 'import' | 'adopt' | 'conflict';

export interface PathTexts {
  hub: string | null;
  file: string | null;
  last: string | null;
}

export const threeWay = ({ hub, file, last }: PathTexts): Outcome => {
  if (hub === null && file === null && last === null) return 'drop';
  if (file === last) return hub === last ? 'idle' : 'export';
  if (hub === last) return 'import';
  return file === hub ? 'adopt' : 'conflict';
};
