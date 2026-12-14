import type { MapFacts, ManifestFacts } from './decide';
import { declaredSymlinks, patternsMatchingNoFile } from './checkDefinitionDoors';
import type { BaseFilesFacts } from './baseFiles';
import {
  categoriesWithoutDefinitions,
  unmappedCategories,
  VERIFICATION_MANIFEST_PATH,
} from './manifest';
import { FEATURE_MAP_CATEGORY, VERIFICATION_CATEGORIES } from './verificationCategories';
import { FEATURE_MAP_PATH } from './featureMap';

export type KindStatus =
  | { id: string; state: 'covered'; check: string; defines: Array<string> }
  | { id: string; state: 'na'; reason: string }
  | { id: string; state: 'waived'; reason: string }
  | { id: string; state: 'missing'; problem: string };

export interface Readiness {
  missing: Array<string>;
  unreadable: Array<string>;
  // every verification kind in list order; empty when the manifest could not be read
  kinds: Array<KindStatus>;
}

const kindsOf = (
  manifest: ManifestFacts,
  definitionProblems: ReadonlyMap<string, string>,
): Array<KindStatus> => {
  if (manifest.kind === 'unreadable') return [];
  return VERIFICATION_CATEGORIES.map((category): KindStatus => {
    if (manifest.kind !== 'ok') {
      return {
        id: category.id,
        state: 'missing',
        problem:
          manifest.kind === 'missing'
            ? `no ${VERIFICATION_MANIFEST_PATH} on the base branch`
            : `${VERIFICATION_MANIFEST_PATH} is not valid: ${manifest.problem}`,
      };
    }
    const mapping = manifest.mappings[category.id];
    if (mapping === undefined) {
      return {
        id: category.id,
        state: 'missing',
        problem: `not in ${VERIFICATION_MANIFEST_PATH}: map it to a check, or mark it n/a with a reason`,
      };
    }
    if (mapping.kind === 'na') return { id: category.id, state: 'na', reason: mapping.reason };
    if (mapping.kind === 'waived') {
      return { id: category.id, state: 'waived', reason: mapping.reason };
    }
    if (mapping.defines.length === 0) {
      return {
        id: category.id,
        state: 'missing',
        problem: `mapped to ${mapping.check} with no "defines": the files whose change could weaken the check`,
      };
    }
    const definitionProblem = definitionProblems.get(category.id);
    if (definitionProblem !== undefined) {
      return { id: category.id, state: 'missing', problem: definitionProblem };
    }
    return { id: category.id, state: 'covered', check: mapping.check, defines: mapping.defines };
  });
};

export interface ReadinessFacts {
  manifest: ManifestFacts;
  map: MapFacts;
  baseFiles: BaseFilesFacts;
}

export const readinessOf = ({ manifest, map, baseFiles }: ReadinessFacts): Readiness => {
  const missing: Array<string> = [];
  const unreadable: Array<string> = [];
  const definitionProblems = new Map<string, string>();
  if (manifest.kind === 'missing') {
    missing.push(`verification manifest (${VERIFICATION_MANIFEST_PATH})`);
  } else if (manifest.kind === 'unreadable') unreadable.push(manifest.problem);
  else if (manifest.kind === 'invalid') {
    missing.push(`valid verification manifest: ${manifest.problem}`);
  } else {
    const unmapped = unmappedCategories(manifest.mappings);
    if (unmapped.length > 0) missing.push(`manifest categories ${unmapped.join(', ')}`);
    const withoutDefines = categoriesWithoutDefinitions(manifest.mappings);
    if (withoutDefines.length > 0) {
      missing.push(
        `check-definition files ("defines") for categories ${withoutDefines.join(', ')}: the files whose change could weaken that category's check`,
      );
    }
    if (baseFiles.kind === 'unreadable') unreadable.push(baseFiles.problem);
    else {
      const dead = patternsMatchingNoFile(manifest.mappings, baseFiles.paths);
      for (const { category, pattern } of dead) {
        definitionProblems.set(
          category,
          `"defines" entry ${pattern} matches no file on the base branch`,
        );
      }
      if (dead.length > 0) {
        missing.push(
          `check-definition files matching no file in the repository: ${dead.map(({ category, pattern }) => `${category}: ${pattern}`).join(', ')}`,
        );
      }
      const linked = declaredSymlinks(manifest.mappings, baseFiles.symlinks);
      for (const { category, path } of linked) {
        definitionProblems.set(
          category,
          `"defines" entry ${path} is a symlink: declare the file it points to`,
        );
      }
      if (linked.length > 0) {
        missing.push(
          `check-definition files that are symlinks, whose target a pull request could change without touching the declared path; declare the files they point to instead: ${linked.map(({ category, path }) => `${category}: ${path}`).join(', ')}`,
        );
      }
    }
    if (manifest.mappings[FEATURE_MAP_CATEGORY]?.kind === 'check') {
      if (map.kind === 'missing') missing.push(`feature map (${FEATURE_MAP_PATH})`);
      else if (map.kind === 'unreadable') unreadable.push(map.problem);
    }
  }
  return { missing, unreadable, kinds: kindsOf(manifest, definitionProblems) };
};
