import { VERIFICATION_CATEGORIES } from '../modules/doorVerdict/verificationCategories';
import type { FakeGithub } from './fakeGithub';

export const READY_CHECK = 'ci';

export const manifestText = (
  mappings: Record<string, { check: string } | { na: string }>,
): string => JSON.stringify({ categories: mappings });

export const READY_MANIFEST = manifestText(
  Object.fromEntries(
    VERIFICATION_CATEGORIES.map((category) => [category.id, { check: READY_CHECK }]),
  ),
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
