import { GithubError, githubApi } from '../github/client';
import type { ProtectionFacts } from './decide';

/*
 * The status checks a base branch requires, read from GitHub with GET only: classic branch
 * protection (`GET /branches/{base}`, whose `protection` GitHub gives only a token with push access)
 * and the rulesets active on the branch (`GET /rules/branches/{base}`, org rulesets included). The
 * required names are the union of both, as GitHub's merge button enforces both. Anything not read
 * whole is never "none": a missing requirement is only ever claimed from a clean read. A read the
 * token has no permission for is `noPermission`, which readiness.ts counts as something the project
 * lacks (the owner's one card says so); any other failure is `unreadable`, which only makes the
 * pull request wait for the owner, as it may pass on the next read.
 */

interface BranchAnswer {
  protected?: boolean;
  protection?: {
    required_status_checks?: {
      enforcement_level?: string;
      contexts?: Array<string>;
      checks?: Array<{ context?: string }>;
    };
  };
}

interface RuleAnswer {
  type?: string;
  parameters?: { required_status_checks?: Array<{ context?: string }> };
}

const unreadable = (problem: string): ProtectionFacts => ({ kind: 'unreadable', problem });

const noPermission = (problem: string): ProtectionFacts => ({ kind: 'noPermission', problem });

const classicRequired = (answer: BranchAnswer): Array<string> | null => {
  if (answer.protected === false) return [];
  const checks = answer.protection?.required_status_checks;
  if (checks === undefined) return null;
  if (checks.enforcement_level === 'off') return [];
  return [
    ...(checks.contexts ?? []),
    ...(checks.checks ?? []).flatMap((check) =>
      check.context === undefined ? [] : [check.context],
    ),
  ];
};

export const readRequiredChecks = async (
  token: string,
  slug: string,
  base: string,
): Promise<ProtectionFacts> => {
  const branch = encodeURIComponent(base);
  try {
    const classic = classicRequired(
      await githubApi.request<BranchAnswer>(token, 'GET', `/repos/${slug}/branches/${branch}`),
    );
    if (classic === null) {
      return noPermission(
        `GitHub did not show the branch protection of ${base} (the token needs push access to read it)`,
      );
    }
    const rules = await githubApi.request<Array<RuleAnswer>>(
      token,
      'GET',
      `/repos/${slug}/rules/branches/${branch}`,
    );
    const ruled = rules
      .filter((rule) => rule.type === 'required_status_checks')
      .flatMap((rule) => rule.parameters?.required_status_checks ?? [])
      .flatMap((check) => (check.context === undefined ? [] : [check.context]));
    return { kind: 'ok', required: [...new Set([...classic, ...ruled])] };
  } catch (error) {
    if (error instanceof GithubError) {
      const lacksPermission = error.kind === 'permission' || error.kind === 'auth';
      return (lacksPermission ? noPermission : unreadable)(
        `GitHub could not be read for the required checks of ${base}: ${error.message}`,
      );
    }
    throw error;
  }
};
