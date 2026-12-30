import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Account from '../../database/models/Account';
import Project from '../../database/models/Project';
import Secret from '../../database/models/Secret';
import {
  AccountCreateSchema,
  AccountPatchSchema,
  ProjectAccountSchema,
} from '../../../shared/validation/Account';
import type { AccountView } from '../../../shared/validation/Account';
import type { ProjectAttributes } from '../../../shared/validation/Project';
import { publishRowUpdated } from '../library/rowUpdated';
import {
  movedByDefault,
  movedByProjects,
  onAccount,
  pushResolving,
  pushSessions,
  sessionsResolving,
} from '../sessions/sessionAccount';
import { SecretsError } from './errors';
import { recordEvents } from './events';
import type { EventInput } from './events';
import { modelCheck } from './modelCheck';
import {
  VIEW_ATTRIBUTES,
  findSecretRow,
  guarded,
  insertSecret,
  oneTestAtATime,
  replaceValue,
  testModelToken,
  viewOf,
} from './store';
import { loadRedactor } from './userRedactor';
import { oneView } from '../oneView';
import { findOwned } from '../findOwned';

/*
 * A user's Claude accounts and their tokens (shared/validation/Account.ts). Every function takes
 * the caller's userId and filters on it, so another user's account or project is a 'notFound'.
 *
 * - Exactly one default while a user has any account: the first one created becomes it, and making
 *   another the default clears the old one in the same transaction, so no reader ever sees two or
 *   none. Every write here takes a per-user advisory lock first, so two of them never interleave.
 * - The token is a 'model' secret (store.ts), named as the account is and renamed with it. A token
 *   is optional: an account without one is 'needsToken' and no session starts on it
 *   (sessions/account.ts). A token replaced clears the account's plan limits, which were the old
 *   token's. removeToken deletes the token and keeps the account, whatever runs on it: the next
 *   turn of a session on it is refused with what to do (add the token).
 * - A project runs on the account its accountId names, or on the default when it names none. The
 *   account's projectIds replace that set as a whole; each project moved writes 'assigned' or
 *   'unassigned' to the change log and is pushed to the owner's clients as a "row updated" project.
 * - Delete is refused, with every reason, while the account is the default and others exist (the
 *   others would have none), while a project runs on it (its key would silently move the project to
 *   the default), or while any session ran on it: sessions.accountId (the account a session's latest
 *   turn ran on) cascades, so the delete would take every such session, with its transcript and
 *   usage, and a running one mid-run; and usage.accountId cascades, so a session that ran on it
 *   before moving to another account would lose what it spent on it. Its token goes with it. A
 *   session pinned to it loses the pin (migration 70) and goes back to following its tree and
 *   project.
 * - Every change that moves the account sessions would run on (the default, a project's account, a
 *   rename, a delete), and a token removed, pushes those sessions' fresh views
 *   (sessions/sessionAccount.ts).
 * - testAccount runs one tiny real turn on the token (modelCheck.ts) and records the result on it,
 *   one Test per account at a time.
 */

const lockAccounts = async (transaction: Transaction, userId: number): Promise<void> => {
  await sequelize.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, {
    bind: [`ai-hub:accounts:${userId}`],
    type: QueryTypes.SELECT,
    transaction,
  });
};

const accountEvent = (
  account: Account,
  action: EventInput['action'],
  previousName: string | null = null,
): EventInput => ({
  secretId: account.secretId,
  kind: 'model',
  action,
  name: account.name,
  previousName,
});

const viewsOf = async (
  userId: number,
  accounts: ReadonlyArray<Account>,
): Promise<Array<AccountView>> => {
  if (accounts.length === 0) return [];
  const secretIds = accounts.flatMap(({ secretId }) => (secretId === null ? [] : [secretId]));
  const secrets =
    secretIds.length === 0
      ? []
      : await Secret.findAll({ where: { userId, id: secretIds }, attributes: VIEW_ATTRIBUTES });
  const projects = await Project.findAll({
    where: { userId, accountId: accounts.map(({ id }) => id) },
    attributes: ['id', 'accountId'],
    order: [['id', 'ASC']],
  });
  const now = new Date();
  return accounts.map((account) => {
    const secret = secrets.find(({ id }) => id === account.secretId);
    return {
      id: account.id,
      name: account.name,
      isDefault: account.isDefault,
      status: account.secretId === null ? 'needsToken' : 'ready',
      token:
        secret === undefined
          ? null
          : viewOf(
              secret.get({ plain: true }),
              [{ type: 'account', id: account.id, name: account.name }],
              // a Claude token is always a secret: its view never shows a value
              null,
              now,
            ),
      projectIds: projects.filter(({ accountId }) => accountId === account.id).map(({ id }) => id),
      createdAt: account.createdAt.toISOString(),
      updatedAt: account.updatedAt.toISOString(),
    };
  });
};

const viewOfAccount = async (userId: number, account: Account): Promise<AccountView> =>
  oneView(
    async (rows) => viewsOf(userId, rows),
    account,
    () => new Error('An account had no view'),
  );

// Pushes an account's whole view to its owner's open clients (a "row updated" account), after any
// write to it but a delete, so a second tab or the top bar never keeps the old name, default, token
// or projects. `publishRowUpdated` never throws.
const pushAccount = (userId: number, view: AccountView): AccountView => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'account', row: view });
  return view;
};

// Pushes the views of accounts a project move changed; a failed read is logged and never fails the move.
const pushAccounts = async (userId: number, ids: ReadonlyArray<number>): Promise<void> => {
  if (ids.length === 0) return;
  try {
    const accounts = await Account.findAll({ where: { userId, id: [...ids] } });
    for (const view of await viewsOf(userId, accounts)) pushAccount(userId, view);
  } catch (error) {
    console.error('Pushing the accounts a project move changed failed', error);
  }
};

export const listAccounts = async (userId: number): Promise<Array<AccountView>> =>
  viewsOf(userId, await Account.findAll({ where: { userId }, order: [['id', 'ASC']] }));

const findAccountRow = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<Account> => {
  const account = await Account.findOne({
    where: { id, userId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (account === null) throw new SecretsError('No such account', 'notFound');
  return account;
};

const clearDefault = async (transaction: Transaction, userId: number): Promise<void> => {
  await Account.update({ isDefault: false }, { where: { userId, isDefault: true }, transaction });
};

/*
 * Gives the account its first token, or seals a new value over the one it has. A new value clears
 * the plan's usage windows the old token reported (the next run reports the new one's), so a
 * different subscription's meters never show under it.
 */
const setToken = async (
  transaction: Transaction,
  account: Account,
  token: string,
): Promise<EventInput> => {
  if (account.secretId === null) {
    const secret = await insertSecret(transaction, {
      userId: account.userId,
      kind: 'model',
      name: account.name,
      value: token,
    });
    await account.update({ secretId: secret.id }, { transaction });
    return accountEvent(account, 'created');
  }
  await replaceValue(
    transaction,
    await findSecretRow(account.userId, account.secretId, transaction),
    token,
  );
  await account.update({ planLimits: null }, { transaction });
  return accountEvent(account, 'replaced');
};

export const createAccount = async (userId: number, input: unknown): Promise<AccountView> => {
  const { name, token, makeDefault } = v.parse(AccountCreateSchema, input);
  const account = await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      await lockAccounts(transaction, userId);
      const isDefault =
        makeDefault || (await Account.count({ where: { userId }, transaction })) === 0;
      if (isDefault) await clearDefault(transaction, userId);
      const created = await Account.create(
        { userId, name, isDefault, weeklyReset: new Date() },
        { transaction },
      );
      // one 'created' line for the account and its token, written once the token has its id
      if (token !== undefined) await setToken(transaction, created, token);
      await recordEvents(transaction, userId, [accountEvent(created, 'created')]);
      return created;
    }),
  );
  if (account.isDefault) await pushResolving(userId, movedByDefault);
  return pushAccount(userId, await viewOfAccount(userId, account));
};

const rename = async (
  transaction: Transaction,
  account: Account,
  name: string,
): Promise<Array<EventInput>> => {
  if (name === account.name) return [];
  const previous = account.name;
  await account.update({ name }, { transaction });
  if (account.secretId !== null) {
    await Secret.update(
      { name },
      { where: { id: account.secretId, userId: account.userId }, transaction },
    );
  }
  return [accountEvent(account, 'renamed', previous)];
};

interface Moved {
  events: Array<EventInput>;
  projectIds: Array<number>;
  // other accounts whose projects moved onto this one, so their rows changed too
  accounts: Array<number>;
}

/*
 * Moves an account's updatedAt when its set of projects changes: the projects are another table's
 * column, so nothing else would, and a client orders the account rows it is pushed by updatedAt.
 */
const touchAccounts = async (
  transaction: Transaction,
  userId: number,
  ids: ReadonlyArray<number>,
): Promise<void> => {
  if (ids.length === 0) return;
  await Account.update({ updatedAt: new Date() }, { where: { userId, id: [...ids] }, transaction });
};

// Makes `projectIds` the whole set of projects that run on the account.
const assignProjects = async (
  transaction: Transaction,
  account: Account,
  projectIds: ReadonlyArray<number>,
): Promise<Moved> => {
  const { userId } = account;
  const wanted = [...new Set(projectIds)];
  const listed =
    wanted.length === 0
      ? []
      : await Project.findAll({
          where: { userId, id: wanted },
          order: [['id', 'ASC']],
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
  if (listed.length !== wanted.length) throw new SecretsError('No such project', 'notFound');
  const onIt = await Project.findAll({
    where: { userId, accountId: account.id },
    order: [['id', 'ASC']],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const arriving = listed.filter(({ accountId }) => accountId !== account.id).map(({ id }) => id);
  const leaving = onIt.filter(({ id }) => !wanted.includes(id)).map(({ id }) => id);
  if (arriving.length > 0) {
    await Project.update(
      { accountId: account.id },
      { where: { userId, id: arriving }, transaction },
    );
  }
  if (leaving.length > 0) {
    await Project.update({ accountId: null }, { where: { userId, id: leaving }, transaction });
  }
  // the accounts the arriving projects left lose one too
  const left = [
    ...new Set(
      listed.flatMap(({ accountId }) =>
        accountId === null || accountId === account.id ? [] : [accountId],
      ),
    ),
  ];
  if (arriving.length > 0 || leaving.length > 0) {
    await touchAccounts(transaction, userId, [account.id, ...left]);
  }
  return {
    events: [
      ...arriving.map((projectId) => ({ ...accountEvent(account, 'assigned'), projectId })),
      ...leaving.map((projectId) => ({ ...accountEvent(account, 'unassigned'), projectId })),
    ],
    projectIds: [...arriving, ...leaving],
    accounts: left,
  };
};

const pushProjects = async (userId: number, projectIds: ReadonlyArray<number>): Promise<void> => {
  if (projectIds.length === 0) return;
  try {
    const projects = await Project.findAll({ where: { userId, id: [...projectIds] } });
    for (const project of projects) {
      publishRowUpdated(userId, {
        type: 'rowUpdated',
        kind: 'project',
        row: project.get({ plain: true }),
      });
    }
  } catch (error) {
    console.error('Pushing the projects an account change moved failed', error);
  }
};

// Renames, makes default, sets the projects or the token (AccountPatchSchema), in one transaction.
export const updateAccount = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<AccountView> => {
  const patch = v.parse(AccountPatchSchema, input);
  const { account, moved, others, defaulted } = await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      await lockAccounts(transaction, userId);
      const row = await findAccountRow(userId, id, transaction);
      const events = patch.name === undefined ? [] : await rename(transaction, row, patch.name);
      const defaults = patch.makeDefault === true && !row.isDefault;
      if (defaults) {
        await clearDefault(transaction, userId);
        await row.update({ isDefault: true }, { transaction });
      }
      if (patch.token !== undefined) events.push(await setToken(transaction, row, patch.token));
      const assigned =
        patch.projectIds === undefined
          ? { events: [], projectIds: [], accounts: [] }
          : await assignProjects(transaction, row, patch.projectIds);
      await recordEvents(transaction, userId, [...events, ...assigned.events]);
      return {
        account: row,
        moved: assigned.projectIds,
        others: assigned.accounts,
        defaulted: defaults,
      };
    }),
  );
  // the project set moved updatedAt in the database; the pushed row carries it
  await account.reload();
  await pushProjects(userId, moved);
  await pushAccounts(userId, others);
  // which sessions moved is read once the change has landed, and each is pushed once
  const pickers = [
    ...(defaulted ? [movedByDefault] : []),
    ...(moved.length > 0 ? [movedByProjects(moved)] : []),
    ...(patch.name === undefined ? [] : [onAccount(account.id)]),
  ];
  if (pickers.length > 0) {
    await pushResolving(userId, (session) => pickers.some((picks) => picks(session)));
  }
  return pushAccount(userId, await viewOfAccount(userId, account));
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

interface SessionCounts {
  // sessions whose latest turn ran on it, the row naming it
  sessions: number;
  // of those, the ones with a run open now
  running: number;
  // sessions that ran on it before moving to another account: only their usage names it
  movedOn: number;
}

const sessionCounts = async (
  accountId: number,
  transaction: Transaction,
): Promise<SessionCounts> => {
  const [counts] = await sequelize.query<SessionCounts>(
    `SELECT count(*) FILTER (WHERE "accountId" = $1)::int AS "sessions",
            count(*) FILTER (WHERE "accountId" = $1 AND EXISTS (
              SELECT 1 FROM "runs" WHERE "runs"."sessionId" = "sessions"."id" AND "runs"."endedAt" IS NULL
            ))::int AS "running",
            count(*) FILTER (WHERE "accountId" <> $1)::int AS "movedOn"
       FROM "sessions"
      WHERE "accountId" = $1
         OR "id" IN (SELECT "sessionId" FROM "usage" WHERE "accountId" = $1)`,
    { bind: [accountId], type: QueryTypes.SELECT, transaction },
  );
  return counts ?? { sessions: 0, running: 0, movedOn: 0 };
};

const deleteReasons = async (
  transaction: Transaction,
  account: Account,
): Promise<Array<string>> => {
  const reasons: Array<string> = [];
  const others = await Account.count({ where: { userId: account.userId }, transaction });
  if (account.isDefault && others > 1) {
    reasons.push('It is the default. Make another account the default first.');
  }
  const projects = await Project.findAll({
    where: { userId: account.userId, accountId: account.id },
    attributes: ['name'],
    order: [['name', 'ASC']],
    transaction,
  });
  if (projects.length > 0) {
    const names = projects.map(({ name }) => name).join(', ');
    reasons.push(
      `${names} ${projects.length === 1 ? 'runs' : 'run'} on it. Move ${projects.length === 1 ? 'it' : 'them'} to another account first.`,
    );
  }
  const { sessions, running, movedOn } = await sessionCounts(account.id, transaction);
  if (running > 0) {
    reasons.push(`${plural(running, 'session')} ${running === 1 ? 'is' : 'are'} running on it.`);
  }
  if (sessions > 0) {
    reasons.push(
      `${plural(sessions, 'session')} ran on it, and deleting it would delete ${sessions === 1 ? 'that session' : 'those sessions'} with ${sessions === 1 ? 'its' : 'their'} transcripts and usage.`,
    );
  }
  if (movedOn > 0) {
    reasons.push(
      `${plural(movedOn, 'session')} ran on it before moving to another account, and deleting it would delete what ${movedOn === 1 ? 'that session' : 'those sessions'} spent on it.`,
    );
  }
  return reasons;
};

// The sessions on the account now, read before a delete takes its pins; a failed read is logged and
// pushes nothing (a client reloads over GET on load and reconnect), and never stops the delete.
const sessionsOn = async (userId: number, id: number): Promise<Array<string>> => {
  try {
    return await sessionsResolving(userId, onAccount(id));
  } catch (error) {
    console.error(`Reading the sessions on account ${id} before its delete failed`, error);
    return [];
  }
};

export const deleteAccount = async (userId: number, id: number): Promise<void> => {
  // the sessions its pins decide, read before the delete takes the pins (the push needs them after)
  const pinned = await sessionsOn(userId, id);
  await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      await lockAccounts(transaction, userId);
      const account = await findAccountRow(userId, id, transaction);
      const reasons = await deleteReasons(transaction, account);
      if (reasons.length > 0) {
        throw new SecretsError(
          `${account.name} can't be deleted: ${reasons.join(' ')}`,
          'conflict',
          reasons,
        );
      }
      const { secretId } = account;
      await account.destroy({ transaction });
      if (secretId !== null) await Secret.destroy({ where: { id: secretId, userId }, transaction });
      await recordEvents(transaction, userId, [accountEvent(account, 'deleted')]);
    }),
  );
  // after the commit: the delete has happened, so a failed push is logged, never thrown
  try {
    pushSessions(userId, pinned);
  } catch (error) {
    console.error(`Pushing the sessions account ${id} decided after its delete failed`, error);
  }
};

/*
 * DELETE /accounts/:id/token: deletes the account's token and keeps the account, which shows as
 * 'needsToken' until a token is added again (PATCH with token). Allowed whatever uses the account
 * (the default, projects, pinned or running sessions): a turn already running keeps the token it
 * started with, and the next turn of a session on it is refused with the "add its token" message
 * (sessions/account.ts). The plan's usage windows go with the token. Writes 'deleted' for the
 * token to the change log, and pushes the views of the sessions on the account. An account with no
 * token is a 'conflict'.
 */
export const removeToken = async (userId: number, id: number): Promise<AccountView> => {
  const account = await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      await lockAccounts(transaction, userId);
      const row = await findAccountRow(userId, id, transaction);
      const { secretId } = row;
      if (secretId === null) {
        const reason = `${row.name} has no token to remove.`;
        throw new SecretsError(reason, 'conflict', [reason]);
      }
      const event = accountEvent(row, 'deleted');
      await row.update({ secretId: null, planLimits: null }, { transaction });
      await Secret.destroy({ where: { id: secretId, userId, kind: 'model' }, transaction });
      await recordEvents(transaction, userId, [event]);
      return row;
    }),
  );
  await pushResolving(userId, onAccount(account.id));
  return pushAccount(userId, await viewOfAccount(userId, account));
};

/*
 * POST /accounts/:id/test: one tiny real turn on the account's token (modelCheck.ts), its result
 * and time recorded on the token with a 'tested' line in the log (store.ts testModelToken). An
 * account with no token has nothing to test, and a second Test while one runs is refused; both are
 * a 'conflict'. The turn's stderr, logged when it fails, is scrubbed of the user's secret values.
 */
export const testAccount = async (userId: number, id: number): Promise<AccountView> => {
  const account = await findOwned(
    Account,
    { id, userId },
    () => new SecretsError('No such account', 'notFound'),
  );
  const { secretId } = account;
  if (secretId === null) {
    throw new SecretsError(
      `${account.name} has no token to test. Add its token first.`,
      'conflict',
    );
  }
  await oneTestAtATime(
    `account:${account.id}`,
    `A Test of ${account.name}'s token is already running. Wait for its result.`,
    async () => {
      const redactor = await loadRedactor(userId);
      await testModelToken(userId, secretId, async (token) => modelCheck(token, redactor));
    },
  );
  return pushAccount(userId, await viewOfAccount(userId, account));
};

// The account one project runs on (ProjectAccountSchema): one of the user's, or null for the default.
export const assignProjectAccount = async (
  userId: number,
  projectId: number,
  input: unknown,
): Promise<ProjectAttributes> => {
  const { accountId } = v.parse(ProjectAccountSchema, input);
  const { project, accountIds } = await guarded(async () =>
    sequelize.transaction(async (transaction) => {
      await lockAccounts(transaction, userId);
      const row = await Project.findOne({
        where: { id: projectId, userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (row === null) throw new SecretsError('No such project', 'notFound');
      if (row.accountId === accountId) return { project: row, accountIds: [] };
      const previous =
        row.accountId === null ? null : await findAccountRow(userId, row.accountId, transaction);
      const next = accountId === null ? null : await findAccountRow(userId, accountId, transaction);
      await row.update({ accountId }, { transaction });
      await touchAccounts(
        transaction,
        userId,
        [previous, next].flatMap((held) => (held === null ? [] : [held.id])),
      );
      // a move between two accounts is one 'assigned' line, naming the account it moved to
      const moved = next ?? previous;
      if (moved !== null) {
        const action = next === null ? 'unassigned' : 'assigned';
        await recordEvents(transaction, userId, [{ ...accountEvent(moved, action), projectId }]);
      }
      return {
        project: row,
        accountIds: [previous, next].flatMap((held) => (held === null ? [] : [held.id])),
      };
    }),
  );
  await pushResolving(userId, movedByProjects([projectId]));
  // the accounts the project left and joined each list it (projectIds), so both are pushed
  await pushAccounts(userId, accountIds);
  return project.get({ plain: true });
};
