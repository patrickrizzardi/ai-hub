import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  assignProjectAccount,
  createAccount,
  deleteAccount,
  listAccounts,
  removeToken,
  testAccount,
  updateAccount,
} from '../../modules/secrets/accounts';
import type { AccountView } from '../../../shared/validation/Account';
import type { ProjectAttributes } from '../../../shared/validation/Project';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /accounts: the caller's Claude accounts and their tokens (modules/secrets/accounts.ts), shapes in
 * shared/validation/Account.ts. A token goes in and never comes back out. Every write answers with
 * the full view; the projects a PATCH of projectIds moved arrive as "row updated" messages of kind
 * 'project'. No push carries an account itself: another open page shows an account change after
 * its next GET (parked).
 *
 *   GET    /accounts                AccountView[]
 *   POST   /accounts                AccountCreate -> 201 AccountView
 *   PATCH  /accounts/:id            AccountPatch -> AccountView
 *   DELETE /accounts/:id            204, or 409 { error, reasons } with every reason it is refused
 *   DELETE /accounts/:id/token      no body -> AccountView with status 'needsToken' and token null;
 *                                   the account stays. 409 { error, reasons } when it has no token
 *   POST   /accounts/:id/test       no body -> AccountView, its token's testedAt and testResult
 *                                   ('accepted' | 'refused' | 'unreachable') set by one tiny real
 *                                   turn on it; 409 for an account with no token, or while a Test
 *                                   of it is already running
 *   PUT    /projects/:id/account    { accountId: number | null } -> the project row, the answer
 *                                   alone (no project push)
 *
 * Another user's account or project is a 404, the same as one that does not exist. A change that
 * moves the account sessions would run on (PUT /projects/:id/account included), and a token
 * removed, also pushes those sessions' views as "row updated" messages of kind 'session'.
 */
export const registerAccountRoutes = (api: RouteGroup): void => {
  api.get('/accounts', async (ctx: AuthedContext): Promise<Array<AccountView>> =>
    listAccounts(ctx.state.userId),
  );

  api.post('/accounts', async (ctx: AuthedContext): Promise<AccountView> => {
    const account = await createAccount(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return account;
  });

  api.patch('/accounts/:id', async (ctx: AuthedContext): Promise<AccountView> =>
    updateAccount(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/accounts/:id', async (ctx: AuthedContext): Promise<void> => {
    await deleteAccount(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.delete('/accounts/:id/token', async (ctx: AuthedContext): Promise<AccountView> =>
    removeToken(ctx.state.userId, idParam(ctx)),
  );

  api.post('/accounts/:id/test', async (ctx: AuthedContext): Promise<AccountView> =>
    testAccount(ctx.state.userId, idParam(ctx)),
  );

  api.put('/projects/:id/account', async (ctx: AuthedContext): Promise<ProjectAttributes> =>
    assignProjectAccount(ctx.state.userId, idParam(ctx), ctx.request.body),
  );
};
