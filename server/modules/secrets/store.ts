import {
  BaseError,
  ForeignKeyConstraintError,
  Op,
  QueryTypes,
  UniqueConstraintError,
} from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Account from '../../database/models/Account';
import Project from '../../database/models/Project';
import Secret from '../../database/models/Secret';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import { plainValues } from './plainValues';
import { lockProjectEnv, serviceVariableHolding } from './projectEnvNames';
import type { SecretAttributes } from '../../database/models/Secret';
import {
  ENV_NAME_PATTERN,
  GIT_SECRET_NAME,
  isReservedEnvName,
  SecretCreateSchema,
  SecretListQuerySchema,
  SecretPatchSchema,
} from '../../../shared/validation/Secret';
import type {
  ListedSecretKind,
  SecretKind,
  SecretTestResult,
  SecretUser,
  SecretView,
} from '../../../shared/validation/Secret';
import { publishRowUpdated } from '../library/rowUpdated';
import { activeKeyring, open, seal, SecretOpenError } from './crypto';
import { SecretsError } from './errors';
import { recordEvents } from './events';
import type { EventInput } from './events';
import { githubCheck } from './github';
import type { RedactionEntry } from './redact';

/*
 * The secrets store: every way to write a secret, list what is stored, and read one value back.
 * Every function takes the caller's userId and filters on it, so another user's secret is a
 * 'notFound', the same as one that does not exist.
 *
 * Values go in sealed (crypto.ts) and come out only to the hub's own server side consumers: one at
 * a time through readSecret (the GitHub token for a clone or a git tool's call, a turn's Claude token)
 * or readServerKey (a server's SSH key, for the connector), a project's set through
 * projectEnvironment (its agents' variables), and every secret value of a user through
 * redactionEntries (the scrubbing pass, userRedactor.ts); nothing that answers a request or writes a
 * log line ever holds one. The one value a view carries is a plain project variable's (plain
 * configuration, not a secret: secretViews opens it), and redactionEntries leaves those out. Reads
 * that build a view load no ciphertext but a plain variable's (VIEW_ATTRIBUTES, plainValues.ts). A
 * database error from a write is replaced before it leaves here
 * (guarded): Sequelize's errors carry the statement's parameters, which hold the ciphertext, and
 * the transport logs unexpected errors whole.
 *
 * A secret's id is taken from the sequence before the insert, because the ciphertext is bound to
 * it. Every change writes its line in the change log (events.ts) in the same transaction.
 *
 * Model secrets (a Claude account's token) are written through accounts.ts, which calls the row
 * helpers below; this file refuses to create one, to rename one, to replace its value, or to delete
 * one an account runs on.
 */

const DAY_MS = 86_400_000;
const MAX_NAMED = 5;

// Every column but the sealed value and its key version.
export const VIEW_ATTRIBUTES: Array<keyof SecretAttributes> = [
  'id',
  'userId',
  'kind',
  'name',
  'multiline',
  'plain',
  'projectId',
  'envName',
  'expiresAt',
  'lastUsedAt',
  'testedAt',
  'testResult',
  'createdAt',
  'updatedAt',
];

export type SecretRow = Omit<SecretAttributes, 'ciphertext' | 'nonce' | 'keyVersion'>;

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

// A service or server secret is never listed or shown (Secret.ts); a view of one is a bug, refused
// here.
const listedKind = (kind: SecretKind): ListedSecretKind => {
  if (kind === 'service' || kind === 'server') throw new Error(`A ${kind} secret has no view`);
  return kind;
};

// `shown` is the opened value of a plain variable (plainValues.ts); a secret's view never carries
// one, whatever is passed.
export const viewOf = (
  secret: SecretRow,
  usedBy: Array<SecretUser>,
  shown: string | null,
  now: Date = new Date(),
): SecretView => {
  const expiresIn = secret.expiresAt === null ? null : secret.expiresAt.getTime() - now.getTime();
  return {
    id: secret.id,
    kind: listedKind(secret.kind),
    name: secret.name,
    projectId: secret.projectId,
    envName: secret.envName,
    multiline: secret.multiline,
    plain: secret.plain,
    value: secret.plain ? shown : null,
    status: expiresIn !== null && expiresIn <= 0 ? 'expired' : 'saved',
    expiresAt: iso(secret.expiresAt),
    expiresInDays: expiresIn === null ? null : Math.ceil(expiresIn / DAY_MS),
    lastUsedAt: iso(secret.lastUsedAt),
    testedAt: iso(secret.testedAt),
    testResult: secret.testResult,
    usedBy,
    createdAt: secret.createdAt.toISOString(),
    updatedAt: secret.updatedAt.toISOString(),
  };
};

// The projects a user's GitHub token serves (their clone and their git tools): every project with
// a GitHub address.
const githubProjects = async (
  userId: number,
  transaction?: Transaction,
): Promise<Array<SecretUser>> =>
  (
    await Project.findAll({
      where: { userId, githubUrl: { [Op.ne]: null } },
      attributes: ['id', 'name'],
      order: [['name', 'ASC']],
      ...(transaction === undefined ? {} : { transaction }),
    })
  ).map(({ id, name }) => ({ type: 'project' as const, id, name }));

/*
 * The views of a user's secrets, each with what uses it and a plain variable's value, in three
 * queries at most. Given the transaction that wrote the rows, it reads them as that transaction sees
 * them.
 */
export const secretViews = async (
  userId: number,
  rows: ReadonlyArray<SecretRow>,
  transaction?: Transaction,
): Promise<Array<SecretView>> => {
  const modelIds = rows.filter((row) => row.kind === 'model').map((row) => row.id);
  const accounts =
    modelIds.length === 0
      ? []
      : await Account.findAll({
          where: { userId, secretId: modelIds },
          attributes: ['id', 'name', 'secretId'],
          ...(transaction === undefined ? {} : { transaction }),
        });
  const clones = rows.some((row) => row.kind === 'git')
    ? await githubProjects(userId, transaction)
    : [];
  const values = await plainValues(userId, rows, transaction);
  const now = new Date();
  return rows.map((row) => {
    if (row.kind === 'git') return viewOf(row, clones, null, now);
    const account = accounts.find((candidate) => candidate.secretId === row.id);
    const usedBy: Array<SecretUser> =
      account === undefined ? [] : [{ type: 'account', id: account.id, name: account.name }];
    return viewOf(row, usedBy, values.get(row.id) ?? null, now);
  });
};

const CONFLICTS: Readonly<Record<string, string>> = {
  serviceEnvEntries_project_envName_key: 'This project already has a variable with that name',
  secrets_user_kind_name_key: 'You already have a secret of this kind with that name',
  secrets_project_env_name_key: 'This project already has a secret with that variable name',
  secrets_project_name_key: 'This project already has a secret with that name',
  accounts_userId_name_key: 'You already have an account with that name',
};

export const constraintOf = (error: BaseError): string | undefined => {
  const constraint = (error as { parent?: { constraint?: unknown } }).parent?.constraint;
  return typeof constraint === 'string' ? constraint : undefined;
};

/*
 * Runs a write and replaces a database error with one that holds nothing of the statement: a
 * name already taken becomes the 'conflict' a user can act on, a project that is not the user's a
 * 'notFound', and anything else a plain error naming only the error class and the constraint.
 */
export const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof BaseError)) throw error;
    const constraint = constraintOf(error);
    if (error instanceof UniqueConstraintError) {
      throw new SecretsError(
        CONFLICTS[constraint ?? ''] ?? 'That name is already taken',
        'conflict',
      );
    }
    if (error instanceof ForeignKeyConstraintError && constraint === 'secrets_project_fkey') {
      throw new SecretsError('No such project', 'notFound');
    }
    throw new Error(
      `A write to the secrets store failed (${error.name}${constraint === undefined ? '' : `, ${constraint}`})`,
    );
  }
};

export const eventOf = (
  secret: SecretRow,
  action: EventInput['action'],
  previousName: string | null = null,
): EventInput => ({
  secretId: secret.id,
  kind: secret.kind,
  action,
  name: secret.name,
  previousName,
  envName: secret.envName,
  projectId: secret.projectId,
});

export const findOwnProject = async (
  userId: number,
  projectId: number,
  transaction: Transaction,
): Promise<Project> => {
  const project = await Project.findOne({ where: { id: projectId, userId }, transaction });
  if (project === null) throw new SecretsError('No such project', 'notFound');
  return project;
};

// One of the user's secrets with its sealed value, locked for the rest of the transaction.
export const findSecretRow = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<Secret> => {
  const secret = await Secret.findOne({
    where: { id, userId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (secret === null) throw new SecretsError('No such secret', 'notFound');
  return secret;
};

export interface NewSecret {
  userId: number;
  kind: SecretKind;
  name: string;
  value: string;
  projectId?: number | null;
  envName?: string | null;
  expiresAt?: Date | null;
  // a project variable only; the database refuses it on any other kind
  plain?: boolean;
}

// The kinds no list shows: their owner (an attachment, a server) holds them.
const UNLISTED_KINDS: ReadonlyArray<SecretKind> = ['service', 'server'];

const isMultiline = (value: string): boolean => /[\r\n]/.test(value);

// Inserts a sealed secret. The caller has checked the project is the user's.
export const insertSecret = async (
  transaction: Transaction,
  fields: NewSecret,
): Promise<Secret> => {
  const [reserved] = await sequelize.query<{ id: number }>(
    `SELECT nextval(pg_get_serial_sequence('"secrets"', 'id')) AS "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (reserved === undefined) throw new Error('The secrets sequence gave no id');
  const { userId, kind, name, value } = fields;
  const sealed = seal(activeKeyring(), value, { userId, kind, id: reserved.id });
  return Secret.create(
    {
      id: reserved.id,
      userId,
      kind,
      name,
      ...sealed,
      multiline: isMultiline(value),
      projectId: fields.projectId ?? null,
      envName: fields.envName ?? null,
      expiresAt: fields.expiresAt ?? null,
      plain: fields.plain ?? false,
    },
    { transaction },
  );
};

const PLAIN_REFUSAL =
  'Only a project variable can be plain configuration; a GitHub token and a Claude token are always secrets';

/*
 * Switches a project variable between plain configuration and a secret, and gives the change log's
 * line for it ('made-plain' or 'made-secret', names only), or null when the flag already stood so.
 * Refused for any other kind. The scrubbing pass a turn already runs keeps the set it loaded, so a
 * variable made secret is scrubbed from the next turn on (redact.ts).
 */
export const setPlain = async (
  transaction: Transaction,
  secret: Secret,
  plain: boolean,
): Promise<EventInput | null> => {
  if (secret.kind !== 'project') throw new SecretsError(PLAIN_REFUSAL, 'invalid');
  if (secret.plain === plain) return null;
  await secret.update({ plain }, { transaction });
  return eventOf(plainRow(secret), plain ? 'made-plain' : 'made-secret');
};

// Seals a new value onto the row, and clears the last Test, which was about the old value.
export const replaceValue = async (
  transaction: Transaction,
  secret: Secret,
  value: string,
): Promise<Secret> =>
  secret.update(
    {
      ...seal(activeKeyring(), value, { userId: secret.userId, kind: secret.kind, id: secret.id }),
      multiline: isMultiline(value),
      testedAt: null,
      testResult: null,
    },
    { transaction },
  );

export const plainRow = (secret: Secret): SecretRow => {
  const { ciphertext: _c, nonce: _n, keyVersion: _k, ...row } = secret.get({ plain: true });
  return row;
};

export const listSecrets = async (userId: number, query: unknown): Promise<Array<SecretView>> => {
  const { kind, projectId } = v.parse(SecretListQuerySchema, query ?? {});
  const rows = await Secret.findAll({
    where: {
      userId,
      kind: kind ?? { [Op.notIn]: UNLISTED_KINDS },
      ...(projectId === undefined ? {} : { projectId }),
    },
    attributes: VIEW_ATTRIBUTES,
    order: [
      ['kind', 'ASC'],
      ['projectId', 'ASC'],
      ['name', 'ASC'],
    ],
  });
  return secretViews(
    userId,
    rows.map((row) => row.get({ plain: true })),
  );
};

const oneView = async (userId: number, secret: Secret): Promise<SecretView> => {
  const [view] = await secretViews(userId, [plainRow(secret)]);
  if (view === undefined) throw new Error('A secret had no view');
  return view;
};

const refuseModel = (input: unknown): void => {
  if (typeof input === 'object' && input !== null && 'kind' in input && input.kind === 'model') {
    throw new SecretsError(
      'A Claude token is added on its account (POST /api/v1/accounts or PATCH /api/v1/accounts/:id)',
      'invalid',
    );
  }
};

// A GitHub token or a project secret (shared/validation/Secret.ts SecretCreateSchema).
export const createSecret = async (userId: number, input: unknown): Promise<SecretView> => {
  refuseModel(input);
  const body = v.parse(SecretCreateSchema, input);
  const secret = await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      if (body.kind === 'project') {
        await findOwnProject(userId, body.projectId, transaction);
        await lockProjectEnv(transaction, body.projectId);
        const held = await serviceVariableHolding(transaction, body.projectId, body.envName);
        if (held !== null) throw new SecretsError(held, 'conflict');
      }
      if (
        body.kind === 'git' &&
        (await Secret.count({ where: { userId, kind: 'git' }, transaction })) > 0
      ) {
        throw new SecretsError('You already have a GitHub token; replace it instead', 'conflict');
      }
      const created = await insertSecret(
        transaction,
        body.kind === 'git'
          ? {
              userId,
              kind: 'git',
              name: GIT_SECRET_NAME,
              value: body.value,
              expiresAt: body.expiresAt,
            }
          : { userId, ...body },
      );
      await recordEvents(transaction, userId, [eventOf(plainRow(created), 'created')]);
      return created;
    }),
  );
  return oneView(userId, secret);
};

const renameRefusal = (kind: SecretKind): string | null => {
  if (kind === 'git') return "The GitHub token's name is fixed";
  if (kind === 'model') return "A Claude token takes its account's name: rename the account";
  if (kind === 'service') return SERVICE_REFUSAL;
  if (kind === 'server') return SERVER_REFUSAL;
  return null;
};

const SERVER_REFUSAL =
  "A server's private key belongs to its server: it cannot be renamed, replaced or deleted here. Set it with PUT /api/v1/servers/:id/key, or remove it with DELETE /api/v1/servers/:id/key.";

const SERVICE_REFUSAL =
  "A service's password is made by the hub and belongs to its attachment: it cannot be renamed, replaced or deleted here. Remove the attachment on the project's Credentials tab instead.";

const MODEL_VALUE_REFUSAL =
  'A Claude token is replaced on its account (PATCH /api/v1/accounts/:id with token), or removed there (DELETE /api/v1/accounts/:id/token)';

/*
 * Renames, replaces the value, sets or clears the expiry, or switches a project variable between
 * plain and secret (SecretPatchSchema), in one transaction. A Claude token's value is written only
 * through its account (accounts.ts), so a value for a model secret is refused here, and plain is
 * refused for a git or model secret.
 */
export const updateSecret = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<SecretView> => {
  const patch = v.parse(SecretPatchSchema, input);
  const secret = await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      const row = await findSecretRow(userId, id, transaction);
      const events: Array<EventInput> = [];
      if (patch.name !== undefined && patch.name !== row.name) {
        const refusal = renameRefusal(row.kind);
        if (refusal !== null) throw new SecretsError(refusal, 'invalid');
        const previous = row.name;
        await row.update({ name: patch.name }, { transaction });
        events.push(eventOf(plainRow(row), 'renamed', previous));
      }
      if (row.kind === 'service') throw new SecretsError(SERVICE_REFUSAL, 'invalid');
      if (row.kind === 'server') throw new SecretsError(SERVER_REFUSAL, 'invalid');
      if (patch.value !== undefined) {
        if (row.kind === 'model') throw new SecretsError(MODEL_VALUE_REFUSAL, 'invalid');
        // a token is one word (TokenValueSchema); a project secret's value is kept as given
        await replaceValue(transaction, row, row.kind === 'git' ? patch.value.trim() : patch.value);
        events.push(eventOf(plainRow(row), 'replaced'));
      }
      if (patch.expiresAt !== undefined && iso(patch.expiresAt) !== iso(row.expiresAt)) {
        await row.update({ expiresAt: patch.expiresAt }, { transaction });
        events.push(eventOf(plainRow(row), 'expiry-changed'));
      }
      if (patch.plain !== undefined) {
        const flipped = await setPlain(transaction, row, patch.plain);
        if (flipped !== null) events.push(flipped);
      }
      await recordEvents(transaction, userId, events);
      return row;
    }),
  );
  return oneView(userId, secret);
};

const namesOf = (users: ReadonlyArray<{ name: string }>): string => {
  const shown = users.slice(0, MAX_NAMED).map(({ name }) => name);
  const more = users.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  if (shown.length === 1) return shown[0] ?? '';
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1) ?? ''}`;
};

// Why a secret cannot be deleted now, one sentence each; empty when nothing uses it.
const inUseReasons = async (secret: Secret, transaction: Transaction): Promise<Array<string>> => {
  if (secret.kind === 'model') {
    const account = await Account.findOne({
      where: { userId: secret.userId, secretId: secret.id },
      transaction,
    });
    return account === null
      ? []
      : [`${account.name} runs on this token. Replace the token, or delete the account instead.`];
  }
  if (secret.kind === 'service') {
    const attachment = await ServiceAttachment.findOne({
      where: { secretId: secret.id },
      transaction,
    });
    return attachment === null
      ? []
      : [
          `The ${attachment.service} ${attachment.version} attachment of project ${attachment.projectId} logs in with it. Remove the attachment instead.`,
        ];
  }
  if (secret.kind === 'server') return [SERVER_REFUSAL];
  if (secret.kind === 'git') {
    const projects = await githubProjects(secret.userId, transaction);
    return projects.length === 0
      ? []
      : [
          `${namesOf(projects)} ${projects.length === 1 ? 'uses it to reach GitHub, for its clone and its' : 'use it to reach GitHub, for their clones and their'} agents' git tools. Replace the token instead, or delete those projects first.`,
        ];
  }
  return [];
};

// Deletes a secret nothing uses; one in use is refused with every reason.
export const deleteSecret = async (userId: number, id: number): Promise<void> => {
  await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      const secret = await findSecretRow(userId, id, transaction);
      const reasons = await inUseReasons(secret, transaction);
      if (reasons.length > 0) {
        throw new SecretsError(
          `${secret.name} is in use: ${reasons.join(' ')}`,
          'conflict',
          reasons,
        );
      }
      await secret.destroy({ transaction });
      await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'deleted')]);
    }),
  );
};

export type SecretLookup =
  number | { kind: 'git' } | { kind: 'project'; projectId: number; envName: string };

const whereOf = (userId: number, lookup: SecretLookup): Record<string, unknown> => {
  if (typeof lookup === 'number') return { userId, id: lookup };
  if (lookup.kind === 'git') return { userId, kind: 'git' };
  return { userId, kind: 'project', projectId: lookup.projectId, envName: lookup.envName };
};

const stampedPush = async (userId: number, secret: Secret): Promise<void> => {
  try {
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'secret',
      row: await oneView(userId, secret),
    });
  } catch (error) {
    console.error(`Pushing secret ${secret.id} after a read failed`, error);
  }
};

/*
 * The one way a value leaves the store: for the hub's own consumers on the server, never for a
 * response. Stamps lastUsedAt (not updatedAt, which is when the owner last changed it) and pushes
 * the secret's fresh row to the owner's clients as a "row updated" message. A lookup that finds
 * nothing is a 'notFound'; a value that will not open throws crypto.ts SecretOpenError.
 */
export const readSecret = async (userId: number, lookup: SecretLookup): Promise<string> => {
  const secret = await Secret.findOne({ where: whereOf(userId, lookup) });
  // a server key opens through readServerKey alone, and a service password through its module
  if (secret === null || UNLISTED_KINDS.includes(secret.kind)) {
    throw new SecretsError('No such secret', 'notFound');
  }
  const value = open(activeKeyring(), secret, {
    userId: secret.userId,
    kind: secret.kind,
    id: secret.id,
  });
  await secret.update({ lastUsedAt: new Date() }, { silent: true });
  await stampedPush(userId, secret);
  return value;
};

/*
 * The private key of a server, for hostAccess alone (modules/hostAccess/servers.ts targetOf, the
 * connector's way to a login): the one place a server key is opened. Not a use the Secrets page
 * shows, since the secret is never listed, so nothing is pushed; lastUsedAt is stamped. A key that
 * is not the user's, not of kind server or gone is a 'notFound'; one that will not open throws
 * crypto.ts SecretOpenError.
 */
export const readServerKey = async (userId: number, id: number): Promise<string> => {
  const secret = await Secret.findOne({ where: { id, userId, kind: 'server' } });
  if (secret === null) throw new SecretsError('No such secret', 'notFound');
  const value = open(activeKeyring(), secret, {
    userId: secret.userId,
    kind: secret.kind,
    id: secret.id,
  });
  await secret.update({ lastUsedAt: new Date() }, { silent: true });
  return value;
};

/*
 * A project's secrets as the environment variables of its sessions' agents (claude/execute.ts):
 * envName to value. A use like readSecret: each one's lastUsedAt is stamped and its fresh row pushed.
 * The name is checked again here (EnvNameSchema refused it on the way in): a row whose name is not
 * a variable name, or is one the hub or the sandbox owns (HOME, PATH, CLAUDE_*, the token's
 * descriptor and the rest of shared/validation/Secret.ts RESERVED_ENV_NAMES), is left out and
 * logged by id and name, so a row written around the API can never override the agent's own
 * environment. A value that will not open (sealed with a key this hub does not hold, or damaged)
 * refuses the turn with a SecretsError that names the secret and says to enter it again, which the
 * turn shows as written (claude/execute.ts).
 */
export const projectEnvironment = async (
  userId: number,
  projectId: number,
): Promise<Record<string, string>> => {
  const rows = await Secret.findAll({ where: { userId, kind: 'project', projectId } });
  const env: Record<string, string> = {};
  const used: Array<Secret> = [];
  for (const row of rows) {
    const name = row.envName ?? '';
    if (!ENV_NAME_PATTERN.test(name) || isReservedEnvName(name)) {
      console.error(`Project secret ${row.id} (${name}) was not given to the agent: reserved name`);
      continue;
    }
    try {
      env[name] = open(activeKeyring(), row, { userId, kind: row.kind, id: row.id });
    } catch (error) {
      if (!(error instanceof SecretOpenError)) throw error;
      console.error(`Project secret ${row.id} (${name}) would not open for a turn`, error);
      throw new SecretsError(
        `The project secret ${name} ("${row.name}") can't be read with the hub's key. Enter its value again in the project's secrets, or delete it, then send the message again.`,
        'conflict',
      );
    }
    used.push(row);
  }
  if (used.length === 0) return env;
  const now = new Date();
  await Secret.update(
    { lastUsedAt: now },
    { where: { userId, id: used.map(({ id }) => id) }, silent: true },
  );
  try {
    const views = await secretViews(
      userId,
      used.map((row) => ({ ...plainRow(row), lastUsedAt: now })),
    );
    for (const view of views) {
      publishRowUpdated(userId, { type: 'rowUpdated', kind: 'secret', row: view });
    }
  } catch (error) {
    console.error(`Pushing the secrets of project ${projectId} after a read failed`, error);
  }
  return env;
};

/*
 * Every secret value the user holds, each with the name it is shown as when scrubbed: a project
 * secret's variable name, else its own name (the GitHub token, an account's name for its token).
 * A plain project variable is configuration, not a secret, and is left out, so its value passes
 * through agent output as written. For the redaction pass alone (userRedactor.ts), which is not a
 * use: nothing is stamped or pushed. A value that will not open is left out and logged by id;
 * scrubbing the rest goes on.
 */
export const redactionEntries = async (userId: number): Promise<Array<RedactionEntry>> => {
  const rows = await Secret.findAll({ where: { userId, plain: false } });
  // a user with nothing stored needs no key
  if (rows.length === 0) return [];
  const keyring = activeKeyring();
  return rows.flatMap((row) => {
    try {
      const value = open(keyring, row, { userId, kind: row.kind, id: row.id });
      return [{ label: row.envName ?? row.name, value }];
    } catch (error) {
      console.error(`Secret ${row.id} would not open for redaction`, error);
      return [];
    }
  });
};

/*
 * One Test at a time per row: a Test calls out (GitHub, or a real sandboxed turn of up to a minute
 * for a Claude token), so a second one while the first runs is refused as a 'conflict' instead of
 * stacking calls. Keyed by the row in this process, the only one that runs Tests; released however
 * the Test ends.
 */
const testing = new Set<string>();

export const oneTestAtATime = async <T>(
  key: string,
  refusal: string,
  work: () => Promise<T>,
): Promise<T> => {
  if (testing.has(key)) throw new SecretsError(refusal, 'conflict');
  testing.add(key);
  try {
    return await work();
  } finally {
    testing.delete(key);
  }
};

/*
 * The Test of the user's GitHub token (github.ts): asks GitHub whether it is accepted, stores the
 * result and its time on the row (not updatedAt), and writes 'tested' to the log. Only a git secret
 * has a Test here; a project secret has none, since the hub cannot know what it is for. A second
 * Test while one runs is a 'conflict'.
 */
export const testSecret = async (userId: number, id: number): Promise<SecretView> => {
  const secret = await Secret.findOne({ where: { id, userId } });
  if (secret === null) throw new SecretsError('No such secret', 'notFound');
  if (secret.kind !== 'git') {
    throw new SecretsError(
      'Only the GitHub token has a Test here; a Claude token is tested on its account (POST /api/v1/accounts/:id/test)',
      'invalid',
    );
  }
  return oneTestAtATime(
    `secret:${secret.id}`,
    'A Test of the GitHub token is already running. Wait for its result.',
    async () => recordTest(userId, secret, githubCheck),
  );
};

/*
 * The Test of a Claude token (accounts.ts testAccount, modelCheck.ts): the same record as a GitHub
 * token's, of the model secret an account runs on. Not a use: lastUsedAt stays.
 */
export const testModelToken = async (
  userId: number,
  id: number,
  check: (value: string) => Promise<SecretTestResult>,
): Promise<SecretView> => {
  const secret = await Secret.findOne({ where: { id, userId, kind: 'model' } });
  if (secret === null) throw new SecretsError('No such secret', 'notFound');
  return recordTest(userId, secret, check);
};

/*
 * Runs the check on the value and records its result and time on the row, with a 'tested' line.
 * The check takes time, and the value may be replaced meanwhile: the result is about the value that
 * was tested, so it is recorded only while the row still holds that value (the same nonce and
 * ciphertext, read under the row's lock), and a row replaced in between is answered as it stands,
 * with no result and no line.
 */
const recordTest = async (
  userId: number,
  secret: Secret,
  check: (value: string) => Promise<SecretTestResult>,
): Promise<SecretView> => {
  const { id } = secret;
  const value = open(activeKeyring(), secret, { userId, kind: secret.kind, id });
  const result = await check(value);
  const tested = await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      const row = await findSecretRow(userId, id, transaction);
      const same = row.nonce.equals(secret.nonce) && row.ciphertext.equals(secret.ciphertext);
      if (!same) return row;
      await row.update({ testedAt: new Date(), testResult: result }, { transaction, silent: true });
      await recordEvents(transaction, userId, [eventOf(plainRow(row), 'tested')]);
      return row;
    }),
  );
  return oneView(userId, tested);
};
