import { VERIFICATION_CATEGORIES } from '../modules/doorVerdict/verificationCategories';
import type { FakeGithub } from './fakeGithub';

export const READY_CHECK = 'ci';

export const READY_DEFINITION_FILE = 'ci/check-definition.cfg';

export const READY_CHECK_MAPPING = { check: READY_CHECK, defines: [READY_DEFINITION_FILE] };

export const manifestText = (
  mappings: Record<string, { check: string; defines?: Array<string> } | { na: string }>,
): string => JSON.stringify({ categories: mappings });

export const READY_MANIFEST = manifestText(
  Object.fromEntries(VERIFICATION_CATEGORIES.map((category) => [category.id, READY_CHECK_MAPPING])),
);

export const routeRequiredChecks = (
  api: FakeGithub,
  slug: string,
  required: Array<string> = [READY_CHECK],
  { base = 'main', tip = null }: { base?: string; tip?: string | (() => string) | null } = {},
): void => {
  api.route('GET', `/repos/${slug}/branches/${base}`, () => ({
    body: {
      ...(tip === null ? {} : { commit: { sha: typeof tip === 'string' ? tip : tip() } }),
      protected: required.length > 0,
      protection: {
        required_status_checks: {
          enforcement_level: required.length > 0 ? 'everyone' : 'off',
          contexts: required,
          checks: [],
        },
      },
    },
  }));
  api.route('GET', `/repos/${slug}/rules/branches/${base}`, { body: [] });
};

export const mainTipOf =
  (repoDir: string): (() => string) =>
  () =>
    new TextDecoder()
      .decode(Bun.spawnSync(['git', '-C', repoDir, 'rev-parse', 'refs/heads/main']).stdout)
      .trim();

export const readyRepositoryFiles = (
  manifest: string = READY_MANIFEST,
): Record<string, string> => ({
  'verification.json': manifest,
  [READY_DEFINITION_FILE]: 'the file that defines the ready check\n',
});
