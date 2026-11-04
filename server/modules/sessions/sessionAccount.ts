import * as v from 'valibot';
import Account from '../../database/models/Account';
import Session from '../../database/models/Session';
import { SessionAccountBodySchema } from '../../../shared/validation/Session';
import type { SessionView } from '../../../shared/validation/Session';
import { LibraryError } from '../library/errors';
import { allEffectiveAccounts } from './account';
import type { SessionAccount } from './account';
import { findSession, ownedSession, publishSessionsUpdated, sessionsAtAndBelow } from './sessions';

/*
 * The account side of a session's view (account.ts works out which account each session runs on):
 * the owner's pin, and the pushes that keep open clients right when something moves the account
 * sessions would run on. A view's accountId is the account the next turn would start on, so these
 * changes move it with no turn running, and each pushes the fresh row of every session it moved as
 * a "row updated" message (.claude/rules/transport-and-state.md):
 *  - a pin set or taken off: the session and every session below it (pushTrees);
 *  - a project moved onto or off an account: the sessions of those projects that no pin decides;
 *  - another account made the default: the sessions nothing else decides;
 *  - an account renamed: the sessions on it, whose accountName changed;
 *  - an account deleted: the sessions its pins decided, read before the delete (pushes);
 *  - an account's token removed: the sessions on it, whose next turn will be refused until a token
 *    is added (secrets/accounts.ts removeToken).
 * Pushes never throw: a failure is logged, and a client reloads over GET on load and reconnect.
 */

/*
 * PATCH /sessions/:id/account (SessionAccountBodySchema): pins the caller's session to one of the
 * caller's accounts, or takes its pin off with null. Another user's session or account answers the
 * same 404 as one that does not exist. The pin does not touch updatedAt (the session's last
 * activity) and does not move a running turn; the next turn starts on it.
 */
export const pinSessionAccount = async (
  userId: number,
  sessionId: string,
  input: unknown,
): Promise<SessionView> => {
  const { accountId } = v.parse(SessionAccountBodySchema, input);
  const session = await ownedSession(userId, sessionId);
  if (accountId !== null && (await Account.count({ where: { id: accountId, userId } })) === 0) {
    throw new LibraryError('No such account', 'notFound');
  }
  if (session.pinnedAccountId !== accountId) {
    await Session.update(
      { pinnedAccountId: accountId },
      { where: { id: session.id, userId }, silent: true },
    );
    // the session's own view is also the answer; other open clients get it pushed with the rest
    await pushTrees(userId, [session.id]);
  }
  return findSession(userId, session.id);
};

// Pushes the sessions at and below these.
export const pushTrees = async (userId: number, rootIds: ReadonlyArray<string>): Promise<void> => {
  try {
    publishSessionsUpdated(userId, await sessionsAtAndBelow(userId, rootIds));
  } catch (error) {
    console.error('Pushing the sessions a pin moved failed', error);
  }
};

// The user's sessions the filter picks, by how each resolves now (account.ts).
export const sessionsResolving = async (
  userId: number,
  pick: (session: SessionAccount) => boolean,
): Promise<Array<string>> =>
  (await allEffectiveAccounts(userId)).filter(pick).map(({ sessionId }) => sessionId);

// Pushes the user's sessions the filter picks, by how each resolves now.
export const pushResolving = async (
  userId: number,
  pick: (session: SessionAccount) => boolean,
): Promise<void> => {
  try {
    publishSessionsUpdated(userId, await sessionsResolving(userId, pick));
  } catch (error) {
    console.error('Pushing the sessions an account change moved failed', error);
  }
};

// What an account change moved, for the pushes above (secrets/accounts.ts).
export const movedByProjects =
  (projectIds: ReadonlyArray<number>) =>
  ({ source, projectId }: SessionAccount): boolean =>
    (source === 'project' || source === 'default') &&
    projectId !== null &&
    projectIds.includes(projectId);

export const movedByDefault = ({ source }: SessionAccount): boolean => source === 'default';

export const onAccount =
  (accountId: number) =>
  (session: SessionAccount): boolean =>
    session.accountId === accountId;

// Pushes a list of sessions read before a change (an account delete's pinned sessions).
export const pushSessions = (userId: number, ids: ReadonlyArray<string>): void => {
  publishSessionsUpdated(userId, ids);
};
