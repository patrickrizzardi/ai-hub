import type { SecretView } from '@shared/validation/Secret';
import type { ServiceVariableView } from '@shared/validation/ServiceAttachment';

import { sourceTag } from '../../services/logic/variables';

/*
 * The rows of a project's variable list: the typed secrets, and the variables its services give
 * beside them. A service's own default variables (DB_HOST, DATABASE_URL, ...) are not listed here,
 * since they belong to the attachment and are shown on the project's Credentials tab; the extras the
 * owner added from a service are, read-only, tagged with where their value comes from.
 */

export type ListedRow =
  | { readonly kind: 'secret'; readonly projectId: number; readonly secret: SecretView }
  | {
      readonly kind: 'service';
      readonly projectId: number;
      readonly variable: ServiceVariableView;
    };

/** The variable's name in the list: what the environment calls it. */
const rowEnvName = (row: ListedRow): string =>
  row.kind === 'secret' ? (row.secret.envName ?? row.secret.name) : row.variable.envName;

/** The friendly name, or null for a service variable added with none. */
export const rowName = (row: ListedRow): string | null =>
  row.kind === 'secret' ? row.secret.name : row.variable.label;

export const rowKey = (row: ListedRow): string =>
  row.kind === 'secret' ? `secret-${row.secret.id}` : `service-${row.variable.id}`;

/**
 * The project secrets and the service extras as list rows, a project's service rows first (what its
 * services give leads, then what was typed), each group in the hub's order.
 */
export const listedRows = (
  secrets: ReadonlyArray<SecretView>,
  variables: ReadonlyArray<ServiceVariableView>,
): Array<ListedRow> => [
  ...variables
    .filter((variable) => !variable.isDefault)
    .map((variable): ListedRow => ({ kind: 'service', projectId: variable.projectId, variable })),
  ...secrets.flatMap((secret): Array<ListedRow> =>
    secret.kind === 'project' && secret.projectId !== null
      ? [{ kind: 'secret', projectId: secret.projectId, secret }]
      : [],
  ),
];

/** Whether the search words are in the row's names or, for a service row, its source. */
export const rowMatches = (row: ListedRow, search: string): boolean => {
  const needle = search.trim().toLowerCase();
  if (needle === '') {
    return true;
  }
  const haystack = [
    rowName(row) ?? '',
    rowEnvName(row),
    row.kind === 'service' ? sourceTag(row.variable) : '',
  ];
  return haystack.some((text) => text.toLowerCase().includes(needle));
};
