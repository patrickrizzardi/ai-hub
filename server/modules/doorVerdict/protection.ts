import { GithubError, githubApi } from '../github/client';
import type { ProtectionFacts } from './decide';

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
      if (error.kind === 'rateLimited') throw error;
      const lacksPermission = error.kind === 'permission' || error.kind === 'auth';
      return (lacksPermission ? noPermission : unreadable)(
        `GitHub could not be read for the required checks of ${base}: ${error.message}`,
      );
    }
    throw error;
  }
};
