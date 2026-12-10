import type { MapFacts, ManifestFacts, ProtectionFacts } from './decide';
import { mappedChecks, unmappedCategories, VERIFICATION_MANIFEST_PATH } from './manifest';
import { FEATURE_MAP_CATEGORY } from './verificationCategories';
import { FEATURE_MAP_PATH } from './featureMap';

/*
 * Whether a project is ready for auto-merge, from what its manifest and its base branch say (pure;
 * decide.ts calls it, the hub files the owner's card from `missing`). Nothing here names a tool:
 * each stack's own manifest says which of its CI checks enforce which category.
 *  - missing: what the project lacks, each a short phrase for the card's title; claimed only from a
 *    clean read;
 *  - unreadable: what could not be read, so readiness is unknown: the pull request waits for the
 *    owner, and no card is filed.
 * Per-pull-request facts (a check that did not pass on this head) are not readiness.
 */

export const NO_PERMISSION_ITEM = "can't read branch protection: the token lacks permission";

export interface Readiness {
  missing: Array<string>;
  unreadable: Array<string>;
}

export interface ReadinessFacts {
  manifest: ManifestFacts;
  protection: ProtectionFacts;
  map: MapFacts;
  baseRef: string;
}

export const readinessOf = ({ manifest, protection, map, baseRef }: ReadinessFacts): Readiness => {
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
    const notRequired = mappedChecks(manifest.mappings).filter(
      (check) => !required.includes(check),
    );
    if (protection.kind === 'ok' && required.length > 0 && notRequired.length > 0) {
      missing.push(`${requiredOn} for ${notRequired.join(', ')}`);
    }
    if (manifest.mappings[FEATURE_MAP_CATEGORY]?.kind === 'check') {
      if (map.kind === 'missing') missing.push(`feature map (${FEATURE_MAP_PATH})`);
      else if (map.kind === 'unreadable') unreadable.push(map.problem);
    }
  }
  return { missing, unreadable };
};
