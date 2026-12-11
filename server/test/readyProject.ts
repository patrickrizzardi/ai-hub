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
  base = 'main',
): void => {
  api.route('GET', `/repos/${slug}/branches/${base}`, {
    body: {
      protected: required.length > 0,
      protection: {
        required_status_checks: {
          enforcement_level: required.length > 0 ? 'everyone' : 'off',
          contexts: required,
          checks: [],
        },
      },
    },
  });
  api.route('GET', `/repos/${slug}/rules/branches/${base}`, { body: [] });
};

export const readyRepositoryFiles = (
  manifest: string = READY_MANIFEST,
): Record<string, string> => ({
  'verification.json': manifest,
  [READY_DEFINITION_FILE]: 'the file that defines the ready check\n',
});
