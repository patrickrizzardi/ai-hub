import { envValueKinds } from '@shared/validation/ServiceAttachment';
import type { AttachPreview, EnvValueKind } from '@shared/validation/ServiceAttachment';

/*
 * Variable names for a second service in one project. Postgres and MySQL both default to DB_HOST,
 * DATABASE_URL and the rest, and so does a second Postgres version, so the second attach is refused
 * on every name. The dialog fills names that start with the service (MYSQL_HOST,
 * MYSQL_DATABASE_URL), then with the service and version (POSTGRES_17_HOST), and the owner can
 * still change each one.
 */

export type EnvNames = Readonly<Partial<Record<EnvValueKind, string>>>;

// the refusals a name gets for being taken in the project, which another prefix can get past
const TAKEN = new Set(['envNameAttachment', 'envNameSecret']);

/** The prefixes to try, in order: the service's, then the service's and the version's. */
export const prefixesFor = (service: string, version: string): ReadonlyArray<string> => {
  const word = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  return [`${word(service)}_`, `${word(service)}_${word(version)}_`];
};

/** A default name moved under `prefix`: DB_HOST becomes MYSQL_HOST, DATABASE_URL MYSQL_DATABASE_URL. */
export const prefixed = (name: string, prefix: string): string =>
  `${prefix}${name.startsWith('DB_') ? name.slice(3) : name}`;

/** Every variable under `prefix`. */
export const namesUnder = (defaults: EnvNames, prefix: string): EnvNames =>
  Object.fromEntries(
    Object.entries(defaults).map(([kind, name]) => [kind, prefixed(name, prefix)]),
  );

/**
 * Whether the preview refuses names only because the project already has them: at least one, and
 * no other refusal (an invalid name, a refused attach), which a prefix would not fix.
 */
export const namesTaken = (preview: AttachPreview): boolean => {
  const refused = preview.env.flatMap(({ refusal }) => (refusal === null ? [] : [refusal.code]));
  return (
    preview.refusal === null &&
    refused.length > 0 &&
    refused.every((code) => TAKEN.has(code)) &&
    preview.databases.every(({ refusal }) => refusal === null)
  );
};

/** The names the preview proposes, by what each carries. */
export const namesOf = (preview: AttachPreview): EnvNames =>
  Object.fromEntries(preview.env.map(({ carries, envName }) => [carries, envName]));

export const sameNames = (a: EnvNames, b: EnvNames): boolean =>
  envValueKinds.every((kind) => a[kind] === b[kind]);
