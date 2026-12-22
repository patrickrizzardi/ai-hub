import type { RouteGroup } from 'yinzerflow';
import type {
  LibraryChangeDetail,
  LibraryChangeEntry,
} from '../../../shared/validation/LibraryChange';
import type { ChangeReach } from '../../../shared/validation/ChangeReach';
import { findChangeReach } from '../../modules/library/changeReach';
import {
  findChangeForOwner,
  findChanges,
  markOpened,
  restoreChange,
} from '../../modules/library/changes';
import { approveAndTell, rejectAndTell } from '../../modules/sessions/changeDecisions';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /library-changes: the owner's Inbox of library changes agents proposed (shared/validation/
 * LibraryChange.ts has the shapes; modules/library/changes.ts the rules). The list and the detail
 * read; approve applies the change and reject declines it, each answering with the request whole,
 * which the client swaps into its state. Approve takes an optional body, { until } for an SSH access
 * request (shared/validation/LibraryChange.ts). A request that cannot be decided (decided already, stale,
 * a name taken, an apply that failed) answers 409 with the reason to show; another user's request
 * answers 404 like a missing one. A decision also tells the proposing session (modules/sessions/
 * changeDecisions.ts), without waiting on it.
 */
export const registerLibraryChangeRoutes = (api: RouteGroup): void => {
  api.get('/library-changes', async (ctx: AuthedContext): Promise<Array<LibraryChangeEntry>> =>
    findChanges(ctx.state.userId, ctx.request.query),
  );

  api.get('/library-changes/:id', async (ctx: AuthedContext): Promise<LibraryChangeDetail> =>
    findChangeForOwner(ctx.state.userId, idParam(ctx)),
  );

  api.post('/library-changes/:id/opened', async (ctx: AuthedContext): Promise<LibraryChangeEntry> =>
    markOpened(ctx.state.userId, idParam(ctx)),
  );

  // who a rule or runbook change reaches, before and after (shared/validation/ChangeReach.ts); any
  // other kind answers 404
  api.get('/library-changes/:id/reach', async (ctx: AuthedContext): Promise<ChangeReach> =>
    findChangeReach(ctx.state.userId, idParam(ctx)),
  );

  api.post(
    '/library-changes/:id/approve',
    async (ctx: AuthedContext): Promise<LibraryChangeDetail> =>
      approveAndTell(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  // the owner's Undo of a withdrawal: the request is pending again
  api.post(
    '/library-changes/:id/restore',
    async (ctx: AuthedContext): Promise<LibraryChangeDetail> =>
      restoreChange(ctx.state.userId, idParam(ctx)),
  );

  api.post(
    '/library-changes/:id/reject',
    async (ctx: AuthedContext): Promise<LibraryChangeDetail> =>
      rejectAndTell(ctx.state.userId, idParam(ctx), ctx.request.body),
  );
};
