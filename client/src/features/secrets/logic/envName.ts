import { capitalise } from '@/lib/words';
import * as v from 'valibot';

import { EnvNameSchema } from '@shared/validation/Secret';

/** The longest variable name the hub takes (shared/validation/Secret.ts EnvNameSchema). */
const ENV_NAME_MAX = 128;

/**
 * The environment variable a friendly name suggests: "Stripe test key" is STRIPE_TEST_KEY. Letters
 * are capitalised, accents dropped, every run of anything else becomes one underscore, and a name
 * that would start with a digit gets a leading underscore. The owner can still edit the result.
 */
export const envNameFrom = (friendly: string): string => {
  const plain = friendly
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const named = /^[0-9]/.test(plain) ? `_${plain}` : plain;
  return named.slice(0, ENV_NAME_MAX).replace(/_+$/, '');
};

/**
 * The friendly name a variable suggests when it is imported: STRIPE_TEST_KEY is "Stripe test
 * key". Underscores become spaces, and only the first letter stays a capital.
 */
export const friendlyNameFrom = (envName: string): string => {
  const words = envName.toLowerCase().replace(/_+/g, ' ').trim();
  return words === '' ? envName : capitalise(words);
};

/** Why the hub would refuse `envName` as a project secret's variable, or null when it takes it. */
export const envNameProblem = (envName: string): string | null => {
  const parsed = v.safeParse(EnvNameSchema, envName);
  return parsed.success ? null : parsed.issues[0].message;
};
