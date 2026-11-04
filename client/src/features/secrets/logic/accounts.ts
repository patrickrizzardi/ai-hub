import type { AccountView } from '@shared/validation/Account';
import type { AccountSource } from '@shared/validation/Session';

import type { Project } from '../../library/api/types';
import type { SessionView } from '../../sessions/api/types';

/**
 * The sessions the page has read: the list, or why there is none yet. A dialog that names who is
 * running on an account says so only from a list it holds, never from an empty default.
 */
export type SessionsRead = ReadonlyArray<SessionView> | 'loading' | 'failed';

/** The sessions working on an account now: a run open, and not set aside. */
export const liveSessionsOn = (
  sessions: ReadonlyArray<SessionView>,
  accountId: number,
): Array<SessionView> =>
  sessions.filter(
    (session) =>
      session.accountId === accountId &&
      !session.retired &&
      (session.state === 'running' || session.state === 'waiting'),
  );

export const defaultAccount = (accounts: ReadonlyArray<AccountView>): AccountView | null =>
  accounts.find((account) => account.isDefault) ?? null;

/**
 * The account a project runs on: its own when it names one, else the default. `own` says which,
 * since a project pinned to the account that is the default keeps it when the default changes.
 */
export const projectAccount = (
  project: Project,
  accounts: ReadonlyArray<AccountView>,
): { readonly account: AccountView | null; readonly own: boolean } => {
  const own = accounts.find((account) => account.id === project.accountId);
  return own === undefined
    ? { account: defaultAccount(accounts), own: false }
    : { account: own, own: true };
};

/** Why a session runs on its account, as the session's header says it after the name. */
export const sourceWords: Readonly<Record<AccountSource, string>> = {
  pinned: 'pinned',
  inherited: 'from the session above',
  project: 'from its project',
  default: 'the default',
};

/** What is wrong with an account's token: none held, or its last Test was refused. */
export const tokenProblem = (account: AccountView): 'noToken' | 'refused' | null => {
  if (account.token === null) {
    return 'noToken';
  }
  return account.token.testResult === 'refused' ? 'refused' : null;
};

/**
 * What to do next for one reason the hub gives for refusing an account's delete, or null when the
 * reason already says it (the default, projects on it) or no advice fits. Only the reasons that
 * name past sessions get the history note, and only for an account with a token to remove: removing
 * the token of the default, or of an account projects run on, would make every session on it fail.
 * Matched on the hub's wording (server/modules/secrets/accounts.ts deleteReasons).
 */
export const deleteAdvice = (reason: string, hasToken: boolean): string | null => {
  if (/\bran on it\b/.test(reason)) {
    return hasToken
      ? 'The account is kept for its history. To stop it running anything, remove its token instead.'
      : 'The account is kept for its history, and with no token nothing can run on it.';
  }
  if (/\b(is|are) running on it\b/.test(reason)) {
    return 'Let the running session finish, or stop it, then try again.';
  }
  return null;
};
