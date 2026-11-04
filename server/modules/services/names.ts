import { createHash } from 'node:crypto';
import { ENV_NAME_PATTERN, isReservedEnvName } from '../../../shared/validation/Secret';
import type { ServiceDefinition } from './definition';
import type { Refusal } from './settings';

/*
 * The names an attachment is made with (docs/services.md, "Attachments, databases and
 * credentials"), as pure functions so each rule is tested on its own:
 *  - userOf: the project's user on every instance it attaches, from its id and nothing else, so two
 *    projects never reach one user (migration 74 checks the same shape);
 *  - slugOf: a project name as a default database name (`ai-hub` -> `ai_hub`);
 *  - sessionDatabase: a session-scoped attachment's copy of a database for one session, the name
 *    plus `_s` and 12 hex characters of the session id's SHA-256, the same for every launch of that
 *    session;
 *  - databaseRefusal and envNameRefusal: why a database or a variable name cannot be used, or null.
 */

export const userOf = (projectId: number): string => `hub_p${projectId}`;

export const SESSION_TAG_LENGTH = 12;

// `_s` and the tag: how much a session-scoped attachment's names grow by
export const SESSION_SUFFIX_LENGTH = 2 + SESSION_TAG_LENGTH;

export const sessionTag = (sessionId: string): string =>
  createHash('sha256').update(sessionId).digest('hex').slice(0, SESSION_TAG_LENGTH);

export const sessionDatabase = (name: string, sessionId: string): string =>
  `${name}_s${sessionTag(sessionId)}`;

// The longest database name every service accepts, and what a session's copy leaves room for
const DATABASE_MAX = 32;

export const slugOf = (projectName: string): string => {
  const slug = projectName
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');
  const named = /^[a-z]/.test(slug) ? slug : `db_${slug}`.replace(/_+$/, '');
  return named.slice(0, DATABASE_MAX - SESSION_SUFFIX_LENGTH).replace(/_+$/, '');
};

/*
 * Why a database name cannot be one of an attachment's, before any server is asked: not a name the
 * service takes (its pattern, which refuses system schemas and reserved names), or, for a
 * session-scoped attachment, a name whose session copies the pattern would refuse.
 */
export const databaseRefusal = (
  definition: ServiceDefinition,
  name: string,
  scope: 'project' | 'session',
): Refusal | null => {
  const probe = scope === 'session' ? sessionDatabase(name, 'probe') : name;
  if (
    name.length > DATABASE_MAX ||
    !definition.namePattern.test(name) ||
    !definition.namePattern.test(probe)
  ) {
    return {
      code: 'databaseNameInvalid',
      message:
        scope === 'session'
          ? `${definition.label} cannot use "${name}" for a per-session database: lowercase letters, digits and underscores, starting with a letter, at most ${DATABASE_MAX - SESSION_SUFFIX_LENGTH} characters, and not a name the server keeps for itself`
          : `${definition.label} cannot use "${name}" as a database: lowercase letters, digits and underscores, starting with a letter, at most ${DATABASE_MAX} characters, and not a name the server keeps for itself`,
    };
  }
  return null;
};

// The other variable names of the project: a typed secret's (with its friendly name) or another
// attachment's (with what to call it).
export interface TakenNames {
  secrets: ReadonlyMap<string, string>;
  attachments: ReadonlyMap<string, string>;
}

const PROXY_NAMES = new Set([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
]);

export const envNameRefusal = (
  name: string,
  taken: TakenNames,
  projectName: string,
): Refusal | null => {
  if (name.length > 128 || !ENV_NAME_PATTERN.test(name)) {
    return {
      code: 'envNameInvalid',
      message: `${name === '' ? 'An empty name' : name} is not a variable name: capital letters, digits and underscores, not starting with a digit, at most 128`,
    };
  }
  if (isReservedEnvName(name)) {
    return {
      code: 'envNameReserved',
      message: PROXY_NAMES.has(name)
        ? `${name} is reserved: the sandbox uses it to reach the internet. Pick another name.`
        : `${name} is reserved: the sandbox or the agent's CLI uses it. Pick another name.`,
    };
  }
  const secret = taken.secrets.get(name);
  if (secret !== undefined) {
    return {
      code: 'envNameSecret',
      message: `${name} is already a ${projectName} secret, "${secret}". Rename this one, or delete that secret first.`,
    };
  }
  const other = taken.attachments.get(name);
  if (other !== undefined) {
    return {
      code: 'envNameAttachment',
      message: `${name} is already a variable of ${projectName}'s ${other} attachment. Pick another name.`,
    };
  }
  return null;
};
