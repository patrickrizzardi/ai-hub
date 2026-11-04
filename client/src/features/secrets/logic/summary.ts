import type { AccountView } from '@shared/validation/Account';
import type { SecretView } from '@shared/validation/Secret';

import { expiryFlag, needsReplacing } from './expiry';

export interface SecretsSummary {
  /** Gaps the hub cannot work around: no Claude account, an account with no token, no GitHub token. */
  readonly required: number;
  /** Secrets due within 30 days or already past their date. */
  readonly expiring: number;
  /** Every value the hub holds. */
  readonly saved: number;
}

/**
 * What a project's Credentials tab says beside its name: "Required" while the account it runs on
 * has no token (or it clones from GitHub and the hub has no token), else how many of its secrets
 * are due, else how many it has. `warn` colours it amber.
 */
export const credentialsCount = (
  project: {
    readonly id: number;
    readonly accountId: number | null;
    readonly githubUrl: string | null;
  },
  secrets: ReadonlyArray<SecretView>,
  accounts: ReadonlyArray<AccountView>,
): { readonly text: string; readonly warn: boolean } | null => {
  const account =
    accounts.find((held) => held.id === project.accountId) ??
    accounts.find((held) => held.isDefault);
  const noGit = project.githubUrl !== null && !secrets.some((secret) => secret.kind === 'git');
  if (account === undefined || account.status === 'needsToken' || noGit) {
    return { text: 'Required', warn: true };
  }
  const own = secrets.filter(
    (secret) => secret.kind === 'project' && secret.projectId === project.id,
  );
  const due = own.filter((secret) => needsReplacing(expiryFlag(secret))).length;
  if (due > 0) {
    return { text: `${due} expiring`, warn: true };
  }
  return own.length === 0 ? null : { text: String(own.length), warn: false };
};

/** What the Secrets page's count line and the Settings sidebar's count say. */
export const secretsSummary = (
  secrets: ReadonlyArray<SecretView>,
  accounts: ReadonlyArray<AccountView>,
): SecretsSummary => {
  const missingAccount = accounts.length === 0 ? 1 : 0;
  const missingTokens = accounts.filter((account) => account.status === 'needsToken').length;
  const missingGit = secrets.some((secret) => secret.kind === 'git') ? 0 : 1;
  return {
    required: missingAccount + missingTokens + missingGit,
    expiring: secrets.filter((secret) => needsReplacing(expiryFlag(secret))).length,
    saved: secrets.length,
  };
};
