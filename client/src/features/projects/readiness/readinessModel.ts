import type { AutoMergeReadiness, KindReadiness } from '@shared/validation/AutoMergeReadiness';

export interface MissingItem {
  readonly lead: string;
  readonly codes: ReadonlyArray<string>;
}

export const missingItemsOf = (readiness: AutoMergeReadiness): Array<MissingItem> => {
  const items: Array<MissingItem> = [];
  if (readiness.manifest.state === 'missing') {
    items.push({ lead: 'no verification.json', codes: [] });
  } else if (readiness.manifest.state === 'invalid') {
    items.push({ lead: 'verification.json is not valid', codes: [] });
  } else {
    const missingKinds = readiness.kinds.filter((kind) => kind.state === 'missing');
    if (missingKinds.length > 0) {
      items.push({ lead: 'kinds', codes: missingKinds.map((kind) => kind.id) });
    }
  }
  if (readiness.featureMap.needed && readiness.featureMap.state === 'missing') {
    items.push({ lead: 'feature map', codes: [] });
  }
  return items;
};

export const isCoveredOrNa = (kind: KindReadiness): boolean => kind.state !== 'missing';

export const kindsInGroup = (
  readiness: AutoMergeReadiness,
  group: KindReadiness['group'],
): Array<KindReadiness> => readiness.kinds.filter((kind) => kind.group === group);

export const evidenceFiles = (defines: ReadonlyArray<string>): string => {
  const [only] = defines;
  return defines.length === 1 && only !== undefined ? only : `${defines.length} definition files`;
};

export type SetupRowState = 'found' | 'missing';

export interface SetupRow {
  readonly id: 'verification.json' | 'feature-map.json';
  readonly catches: string;
  readonly state: SetupRowState;
  readonly detail: string;
}

export const branchOf = (readiness: AutoMergeReadiness): string =>
  readiness.baseRef ?? 'the default branch';

const manifestDetail = (readiness: AutoMergeReadiness): string => {
  const { manifest, kinds } = readiness;
  if (manifest.state === 'found') {
    return `valid; ${manifest.namedKinds} of ${kinds.length} kinds named`;
  }
  if (manifest.state === 'missing') return `No verification.json on ${branchOf(readiness)}.`;
  return manifest.problem ?? 'verification.json could not be read.';
};

export const setupRowsOf = (readiness: AutoMergeReadiness): Array<SetupRow> => {
  const { manifest, featureMap } = readiness;
  const rows: Array<SetupRow> = [
    {
      id: 'verification.json',
      catches: 'maps each kind to a check, n/a with a reason, or waived by Chief',
      state: manifest.state === 'found' ? 'found' : 'missing',
      detail: manifestDetail(readiness),
    },
  ];
  if (featureMap.needed) {
    rows.push({
      id: 'feature-map.json',
      catches: 'needed because ui-proof is mapped to a check',
      state: featureMap.state === 'ok' ? 'found' : 'missing',
      detail:
        featureMap.state === 'ok' ? 'valid' : `No feature-map.json on ${branchOf(readiness)}.`,
    });
  }
  return rows;
};
