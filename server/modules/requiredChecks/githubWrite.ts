import { GithubError, githubApi } from '../github/client';
import { branchPath } from '../worktrees/github';
import { readRequiredChecks } from '../doorVerdict/protection';

export const RULESET_NAME = 'Required checks (AI Hub)';

export type SetResult =
  { kind: 'set'; how: string } | { kind: 'refused' | 'unconfirmed'; detail: string };

interface RulesetListed {
  id?: number;
  name?: string;
}

interface ClassicProtection {
  required_status_checks?: { strict?: boolean; contexts?: Array<string> };
}

const rulesetBody = (branch: string, names: ReadonlyArray<string>): object => ({
  name: RULESET_NAME,
  target: 'branch',
  enforcement: 'active',
  conditions: { ref_name: { include: [`refs/heads/${branch}`], exclude: [] } },
  rules: [
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: names.map((context) => ({ context })),
      },
    },
  ],
});

const TRANSIENT: ReadonlyArray<GithubError['kind']> = ['rateLimited', 'auth', 'unreachable'];

const refusalOrThrow = (error: unknown): GithubError => {
  if (error instanceof GithubError && !TRANSIENT.includes(error.kind)) return error;
  throw error;
};

const viaRuleset = async (
  token: string,
  slug: string,
  branch: string,
  names: ReadonlyArray<string>,
): Promise<string> => {
  const existing = await githubApi.request<Array<RulesetListed>>(
    token,
    'GET',
    `/repos/${slug}/rulesets?includes_parents=false`,
  );
  const ours = existing.find((ruleset) => ruleset.name === RULESET_NAME);
  const body = rulesetBody(branch, names);
  if (ours?.id === undefined) {
    await githubApi.request(token, 'POST', `/repos/${slug}/rulesets`, body);
    return 'a repository ruleset';
  }
  await githubApi.request(token, 'PUT', `/repos/${slug}/rulesets/${ours.id}`, body);
  return 'a repository ruleset';
};

const viaClassicProtection = async (
  token: string,
  slug: string,
  branch: string,
  names: ReadonlyArray<string>,
): Promise<string> => {
  const path = `/repos/${slug}/branches/${branchPath(branch)}/protection`;
  let current: ClassicProtection | null = null;
  try {
    current = await githubApi.request<ClassicProtection>(token, 'GET', path);
  } catch (error) {
    if (!(error instanceof GithubError && error.kind === 'notFound')) throw error;
  }
  if (current === null) {
    await githubApi.request(token, 'PUT', path, {
      required_status_checks: { strict: false, contexts: [...names] },
      enforce_admins: false,
      required_pull_request_reviews: null,
      restrictions: null,
    });
    return 'classic branch protection';
  }
  const existing = current.required_status_checks;
  if (existing === undefined) {
    throw new GithubError(
      `${branch} has branch protection without required status checks, and the hub leaves its other settings alone`,
      'refused',
      0,
    );
  }
  await githubApi.request(token, 'PATCH', `${path}/required_status_checks`, {
    strict: existing.strict ?? false,
    contexts: [...new Set([...(existing.contexts ?? []), ...names])],
  });
  return 'classic branch protection';
};

const writeChecks = async (
  token: string,
  slug: string,
  branch: string,
  names: ReadonlyArray<string>,
): Promise<{ kind: 'written'; how: string } | { kind: 'refused'; detail: string }> => {
  try {
    try {
      return { kind: 'written', how: await viaRuleset(token, slug, branch, names) };
    } catch (rulesetError) {
      refusalOrThrow(rulesetError);
      return { kind: 'written', how: await viaClassicProtection(token, slug, branch, names) };
    }
  } catch (error) {
    return { kind: 'refused', detail: refusalOrThrow(error).message };
  }
};

export const setRequiredChecks = async (
  token: string,
  slug: string,
  branch: string,
  names: ReadonlyArray<string>,
): Promise<SetResult> => {
  const written = await writeChecks(token, slug, branch, names);
  if (written.kind === 'refused') return written;
  const { how } = written;
  const readBack = await readRequiredChecks(token, slug, branch);
  if (readBack.kind !== 'ok') {
    return {
      kind: 'unconfirmed',
      detail: `${how} was written but GitHub's answer could not be read back: ${readBack.problem}`,
    };
  }
  const absent = names.filter((name) => !readBack.required.includes(name));
  return absent.length === 0
    ? { kind: 'set', how }
    : {
        kind: 'unconfirmed',
        detail: `${how} was written but GitHub does not list ${absent.join(', ')} as required on ${branch}`,
      };
};
