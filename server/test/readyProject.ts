import { VERIFICATION_CATEGORIES } from '../modules/doorVerdict/verificationCategories';
import type { FakeGithub } from './fakeGithub';

/*
 * What a project holds to be ready for auto-merge (modules/doorVerdict/readiness.ts), for the tests
 * that need a verdict past readiness: a verification manifest that maps every category to the one
 * CI check `ci`, and GitHub answers saying the base branch requires that check.
 */

export const READY_CHECK = 'ci';

export const manifestText = (
  mappings: Record<string, { check: string } | { na: string }>,
): string => JSON.stringify({ categories: mappings });

export const READY_MANIFEST = manifestText(
  Object.fromEntries(
    VERIFICATION_CATEGORIES.map((category) => [category.id, { check: READY_CHECK }]),
  ),
);

// Classic branch protection requiring `required`, and no rulesets, on `base` of `slug`.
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
