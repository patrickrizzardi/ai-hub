import type { MapFacts, ManifestFacts, ProtectionFacts } from './decide';
import { declaredSymlinks, patternsMatchingNoFile } from './checkDefinitionDoors';
import type { HeadFilesFacts } from './headFiles';
import {
  categoriesWithoutDefinitions,
  mappedChecks,
  unmappedCategories,
  VERIFICATION_MANIFEST_PATH,
} from './manifest';
import { FEATURE_MAP_CATEGORY } from './verificationCategories';
import { FEATURE_MAP_PATH } from './featureMap';

export const NO_PERMISSION_ITEM = "can't read branch protection: the token lacks permission";

export interface Readiness {
  missing: Array<string>;
  unreadable: Array<string>;
}

export interface ReadinessFacts {
  manifest: ManifestFacts;
  protection: ProtectionFacts;
  map: MapFacts;
  headFiles: HeadFilesFacts;
  baseRef: string;
}

export const readinessOf = ({
  manifest,
  protection,
  map,
  headFiles,
  baseRef,
}: ReadinessFacts): Readiness => {
  const missing: Array<string> = [];
  const unreadable: Array<string> = [];
  const requiredOn = `required status checks on ${baseRef}`;
  const required = protection.kind === 'ok' ? protection.required : [];
  if (protection.kind === 'unreadable') unreadable.push(protection.problem);
  else if (protection.kind === 'noPermission') missing.push(NO_PERMISSION_ITEM);
  else if (required.length === 0) missing.push(requiredOn);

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
    const notRequired = mappedChecks(manifest.mappings).filter(
      (check) => !required.includes(check),
    );
    if (protection.kind === 'ok' && required.length > 0 && notRequired.length > 0) {
      missing.push(`${requiredOn} for ${notRequired.join(', ')}`);
    }
    if (headFiles.kind === 'unreadable') unreadable.push(headFiles.problem);
    else {
      const dead = patternsMatchingNoFile(manifest.mappings, headFiles.paths);
      if (dead.length > 0) {
        missing.push(
          `check-definition files matching no file in the repository: ${dead.map(({ category, pattern }) => `${category}: ${pattern}`).join(', ')}`,
        );
      }
      const linked = declaredSymlinks(manifest.mappings, headFiles.symlinks);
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
  return { missing, unreadable };
};
